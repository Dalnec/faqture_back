const pool = require('../db');
const { sendMessage, getTextMessageInput } = require('./whatsapp.lib');
const { sendZendyMessage } = require('./zendy.lib');

/**
 * Obtiene el número de teléfono exclusivo para recibir el reporte general de auditoría (Cron #8 y manual).
 * REGLA ESTRICTA: Consulta ÚNICAMENTE 'whatsapp_report_phone'.
 * NO consulta 'whatsapp_report_phone_2' para evitar mezclar reportes generales con comprobantes rechazados.
 */
async function getWhatsAppRecipientPhone() {
    try {
        const res = await pool.query(
            "SELECT value FROM public.settings WHERE key = 'whatsapp_report_phone' AND active = true ORDER BY id_settings DESC"
        );
        const row = res.rows.find((r) => r.value && r.value.trim() !== '');
        if (row) return row.value.trim();
    } catch (e) {
        console.warn('[getWhatsAppRecipientPhone] Error consultando settings:', e.message);
    }

    if (process.env.RECIPIENT_WAID) {
        return process.env.RECIPIENT_WAID.trim();
    }

    return null;
}

/**
 * Retorna el número principal en array para compatibilidad.
 */
async function getWhatsAppRecipientPhones() {
    const phone = await getWhatsAppRecipientPhone();
    return phone ? [phone] : [];
}

/**
 * Formatea una fecha a cadena legible en zona horaria de Perú (America/Lima).
 */
function formatPeruDate(dateValue) {
    if (!dateValue) return 'N/A';
    try {
        const d = new Date(dateValue);
        if (isNaN(d.getTime())) return String(dateValue);
        return d.toLocaleString('es-PE', {
            timeZone: 'America/Lima',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
        })
        .replace('a. m.', 'AM')
        .replace('p. m.', 'PM')
        .replace('a.m.', 'AM')
        .replace('p.m.', 'PM');
    } catch (e) {
        return String(dateValue);
    }
}

/**
 * Consulta y extrae las 6 métricas de diagnóstico sobre las empresas activas:
 * 1. Cantidad de comprobantes rechazados (states = 'R')
 * 2. Comprobantes por declarar de fechas anteriores (date < CURRENT_DATE AND states IN ('N','Y','X','M','S'))
 * 3. Guías por declarar (type IN ('09','31') AND states NOT IN ('E','A'))
 * 4. Comprobantes pendientes de anular (states IN ('P','C'))
 * 5. Errores de Certificado / CDR en respuestas SUNAT (error 2325, 1038, 1039, etc.)
 * 6. Último comprobante recibido (tipo, serie, número, fecha emisión y recepción)
 */
async function getAuditReportData({ tenant = null, concurrency = 20 } = {}) {
    let companyQuery = `
        SELECT id_company, tenant, company, company_number, invoice_date, invoice_status
        FROM public.company 
        WHERE state = true
    `;
    const params = [];
    if (tenant) {
        companyQuery += ` AND tenant = $1`;
        params.push(tenant);
    }
    companyQuery += ` ORDER BY company ASC`;

    const companiesRes = await pool.query(companyQuery, params);
    const companies = companiesRes.rows;

    const results = [];
    const totals = {
        totalCompanies: companies.length,
        companiesWithSalvables: 0,
        companiesWithIssues: 0,
        totalRejectedSalvables: 0,
        totalPendingSalvables: 0,
        totalConsultSalvables: 0,
        totalAttention: 0,
        totalGuiasSalvables: 0,
        totalAnularSalvables: 0,
        companiesWithCertError: 0,
        totalExpired: 0,
        totalExpiredRejected: 0,
        totalExpiredPending: 0,
        totalRejected: 0,
        totalPendingPast: 0,
        totalGuiasPending: 0,
        totalPendingAnular: 0
    };

    // Procesamiento por lotes paralelos con filtro inteligente de actividad reciente (Regla 13 - Escalabilidad 400+ tenants)
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - 8);

    for (let i = 0; i < companies.length; i += concurrency) {
        const batch = companies.slice(i, i + concurrency);
        const batchResults = await Promise.all(
            batch.map(async (c) => {
                const t = c.tenant;
                try {
                    // 1. Verificación instantánea (<0.5ms) del último comprobante mediante índice primario
                    const lastDocRes = await pool.query(`
                        SELECT id_document, type, serie, numero, date, created, states 
                        FROM ${t}.document 
                        ORDER BY id_document DESC LIMIT 1
                    `);

                    if (lastDocRes.rows.length === 0) {
                        return null;
                    }

                    const lastDoc = lastDocRes.rows[0];
                    const lastCreated = lastDoc.created ? new Date(lastDoc.created) : null;

                    // Si no recibió comprobantes en los últimos 8 días, no tiene nada que reportar en la ventana operativa.
                    // Se mira la llegada (`created`) y no la emisión: hay sistemas que envían comprobantes con fechas anteriores.
                    if (!lastCreated || lastCreated < cutoffDate) {
                        return {
                            tenant: t,
                            company: c.company || t,
                            company_number: c.company_number,
                            rejSalv: 0,
                            pendSalv: 0,
                            consultSalv: 0,
                            totalAttention: 0,
                            guiasSalv: 0,
                            anularSalv: 0,
                            rejExpired: 0,
                            pendExpired: 0,
                            expiredTotal: 0,
                            rejected: 0,
                            pendingPast: 0,
                            pendingGuias: 0,
                            pendingAnular: 0,
                            hasCertError: false,
                            certErrorDetail: null,
                            lastDoc: {
                                type: lastDoc.type,
                                serie: lastDoc.serie,
                                numero: lastDoc.numero,
                                dateFormatted: formatPeruDate(lastDoc.date),
                                createdFormatted: formatPeruDate(lastDoc.created),
                                states: lastDoc.states
                            },
                            hasIssues: false
                        };
                    }

                    // 2. Solo para empresas activas recientemente, consultar incidencias en la ventana operativa
                    const countsRes = await pool.query(`
                        SELECT 
                            -- 1. Los rechazados se cuentan aparte, por fecha de llegada (ver rejectedRes)
                            -- 2. Pendientes de declarar llegados en los ultimos 8 dias, sin importar su fecha de emision:
                            --    errores de envio, guias sin enviar y los demas sin enviar que no son del dia
                            count(*) FILTER (
                                WHERE created >= CURRENT_DATE - INTERVAL '8 days'
                                AND (
                                    states IN ('X', 'M')
                                    OR (states IN ('N', 'S') AND date < CURRENT_DATE)
                                    OR (type IN ('09', '31') AND states = 'N')
                                )
                                AND (verified IS NULL OR verified = false)
                            ) as pend_salv,
                            -- 3. Pendientes de consultar: en Y por fecha de llegada; las anulaciones (P/C) siguen por fecha
                            --    de emision, porque de ella depende el plazo de baja (7 dias)
                            count(*) FILTER (
                                WHERE (
                                    (states = 'Y' AND created >= CURRENT_DATE - INTERVAL '8 days')
                                    OR (states IN ('P', 'C') AND date >= CURRENT_DATE - INTERVAL '7 days')
                                )
                                AND (verified IS NULL OR verified = false)
                            ) as consult_salv,
                            -- Guias y anulaciones salvables especificas
                            count(*) FILTER (WHERE type IN ('09', '31') AND states NOT IN ('E', 'A') AND date >= CURRENT_DATE - INTERVAL '3 days') as guias_salv,
                            count(*) FILTER (WHERE states IN ('P', 'C') AND date >= CURRENT_DATE - INTERVAL '7 days') as anular_salv,
                            -- Fuera de tiempo dentro de la ventana evaluada
                            count(*) FILTER (WHERE states = 'R' AND date < CURRENT_DATE - INTERVAL '3 days') as rej_expired,
                            count(*) FILTER (WHERE date < CURRENT_DATE - INTERVAL '3 days' AND states IN ('N', 'Y', 'X', 'M', 'S')) as pend_expired,
                            -- Totales
                            count(*) FILTER (WHERE states = 'R') as rejected,
                            count(*) FILTER (WHERE date < CURRENT_DATE AND states IN ('N', 'Y', 'X', 'M', 'S')) as pending_past,
                            count(*) FILTER (WHERE type IN ('09', '31') AND states NOT IN ('E', 'A')) as pending_guias,
                            count(*) FILTER (WHERE states IN ('P', 'C')) as pending_anular
                        FROM ${t}.document
                        WHERE date >= CURRENT_DATE - INTERVAL '8 days'
                           OR created >= CURRENT_DATE - INTERVAL '8 days'
                    `);

                    // Todos los rechazados sin revisar recibidos en los últimos 8 días, sin importar su fecha de emisión
                    // (usa el índice parcial idx_document_states_rejected)
                    const rejectedRes = await pool.query(`
                        SELECT count(*) AS rej_salv
                        FROM ${t}.document
                        WHERE states = 'R'
                          AND created >= CURRENT_DATE - INTERVAL '8 days'
                          AND (verified IS NULL OR verified = false)
                    `);

                    const rowCounts = countsRes.rows[0] || {};
                    const rejSalv = parseInt(rejectedRes.rows[0]?.rej_salv || 0, 10);
                    const pendSalv = parseInt(rowCounts.pend_salv || 0, 10);
                    const consultSalv = parseInt(rowCounts.consult_salv || 0, 10);
                    const guiasSalv = parseInt(rowCounts.guias_salv || 0, 10);
                    const anularSalv = parseInt(rowCounts.anular_salv || 0, 10);
                    const rejExpired = parseInt(rowCounts.rej_expired || 0, 10);
                    const pendExpired = parseInt(rowCounts.pend_expired || 0, 10);
                    const expiredTotal = rejExpired + pendExpired;

                    const rejected = parseInt(rowCounts.rejected || 0, 10);
                    const pendingPast = parseInt(rowCounts.pending_past || 0, 10);
                    const pendingGuias = parseInt(rowCounts.pending_guias || 0, 10);
                    const pendingAnular = parseInt(rowCounts.pending_anular || 0, 10);

                    // Verificar errores de certificado solo si hay rechazados recientes en la ventana operativa
                    let certErrorDetail = null;
                    if (rejSalv > 0) {
                        const certCheck = await pool.query(`
                            SELECT response_send->'response'->>'code' as code,
                                   response_send->'response'->>'description' as description
                            FROM ${t}.document 
                            WHERE states = 'R' 
                              AND created >= CURRENT_DATE - INTERVAL '8 days'
                              AND (
                                response_send::text ILIKE '%certificado%'
                                OR response_send::text ILIKE '%2325%'
                                OR response_send::text ILIKE '%1038%'
                                OR response_send::text ILIKE '%1039%'
                              )
                            ORDER BY id_document DESC LIMIT 1
                        `);
                        if (certCheck.rows.length > 0) {
                            const desc = certCheck.rows[0].description;
                            const code = certCheck.rows[0].code;
                            if (desc || code) {
                                certErrorDetail = desc || `Error código ${code} (Certificado SUNAT)`;
                            }
                        }
                    }
                    
                    const totalAttention = rejSalv + pendSalv + consultSalv;
                    const hasIssues = totalAttention > 0 || !!certErrorDetail;

                    return {
                        tenant: t,
                        company: c.company || t,
                        company_number: c.company_number,
                        rejSalv,
                        pendSalv,
                        consultSalv,
                        totalAttention,
                        guiasSalv,
                        anularSalv,
                        rejExpired,
                        pendExpired,
                        expiredTotal,
                        rejected,
                        pendingPast,
                        pendingGuias,
                        pendingAnular,
                        hasCertError: !!certErrorDetail,
                        certErrorDetail,
                        lastDoc: {
                            type: lastDoc.type,
                            serie: lastDoc.serie,
                            numero: lastDoc.numero,
                            dateFormatted: formatPeruDate(lastDoc.date),
                            createdFormatted: formatPeruDate(lastDoc.created),
                            states: lastDoc.states
                        },
                        hasIssues
                    };
                } catch (err) {
                    // Esquema no existe o no tiene tabla document
                    return null;
                }
            })
        );

        for (const item of batchResults) {
            if (item) {
                results.push(item);
                if (item.hasIssues) {
                    totals.companiesWithSalvables++;
                    totals.companiesWithIssues++;
                }
                totals.totalRejectedSalvables += item.rejSalv;
                totals.totalPendingSalvables += item.pendSalv;
                totals.totalConsultSalvables += item.consultSalv;
                totals.totalAttention += item.totalAttention;
                totals.totalGuiasSalvables += item.guiasSalv;
                totals.totalAnularSalvables += item.anularSalv;
                if (item.hasCertError) totals.companiesWithCertError++;

                totals.totalExpired += item.expiredTotal;
                totals.totalExpiredRejected += item.rejExpired;
                totals.totalExpiredPending += item.pendExpired;

                totals.totalRejected += item.rejected;
                totals.totalPendingPast += item.pendingPast;
                totals.totalGuiasPending += item.pendingGuias;
                totals.totalPendingAnular += item.pendingAnular;
            }
        }
    }

    // Filtrar únicamente empresas con comprobantes salvables en riesgo o error de certificado
    const alerts = results.filter((r) => r.hasIssues);
    // Ordenar alertas por mayor impacto (primero con errores de cert, luego mayor cantidad de salvables)
    alerts.sort((a, b) => {
        if (a.hasCertError && !b.hasCertError) return -1;
        if (!a.hasCertError && b.hasCertError) return 1;
        return (b.totalAttention || 0) - (a.totalAttention || 0);
    });

    return {
        timestamp: formatPeruDate(new Date()),
        totals,
        alerts,
        all: results
    };
}

/**
 * Traduce el tipo de comprobante a nombre legible
 */
function getDocumentTypeName(type) {
    switch (type) {
        case '01': return 'Factura';
        case '03': return 'Boleta';
        case '07': return 'Nota de Crédito';
        case '08': return 'Nota de Débito';
        case '09': return 'Guía Remitente';
        case '31': return 'Guía Transportista';
        case '80': return 'Nota de Venta';
        default: return `Comprobante (${type || 'Desc.'})`;
    }
}

/**
 * Formatea los datos de auditoría en mensajes de texto para WhatsApp
 * con la arquitectura resumida solicitada para soporte.
 */
function formatWhatsAppReport(auditData) {
    const { timestamp, totals, alerts } = auditData;
    const corteFormatted = timestamp ? timestamp.replace(',', ' –') : formatPeruDate(new Date()).replace(',', ' –');

    const totalPendingDeclare = totals.totalPendingSalvables || 0;
    const totalRejected = totals.totalRejectedSalvables || 0;
    const totalPendingConsult = totals.totalConsultSalvables || 0;
    const totalAttention = totals.totalAttention !== undefined 
        ? totals.totalAttention 
        : (totalPendingDeclare + totalRejected + totalPendingConsult);
    const companiesAttention = alerts ? alerts.length : 0;

    let text = `📋 REPORTE DE COMPROBANTES\n`;
    text += `📅 Fecha y hora de corte: ${corteFormatted}\n\n`;

    text += `Estado de los comprobantes\n`;
    text += `📤 Pendientes de declarar: ${totalPendingDeclare}\n`;
    text += `❌ Rechazados: ${totalRejected}\n`;
    text += `🔎 Pendientes de consultar: ${totalPendingConsult}\n\n`;

    text += `Resumen de atención\n`;
    text += `⚠️ Comprobantes que requieren atención: ${totalAttention}\n`;
    text += `🏢 Empresas que requieren atención: ${companiesAttention}\n\n`;

    text += `Detalle por empresa\n`;
    if (!alerts || alerts.length === 0) {
        text += `• Ninguna empresa requiere atención.\n`;
        return [text.trim()];
    }

    const messages = [];
    let currentMessage = text;

    for (const a of alerts) {
        const companyName = (a.company || a.tenant).trim();
        const count = a.totalAttention !== undefined ? a.totalAttention : (a.pendSalv + a.rejSalv + (a.consultSalv || 0));
        const line = `• ${companyName}: ${count} comprobantes requieren atención.\n`;

        if ((currentMessage + line).length > 3800) {
            messages.push(currentMessage.trim());
            currentMessage = `Detalle por empresa (continuación)\n` + line;
        } else {
            currentMessage += line;
        }
    }

    if (currentMessage.trim().length > 0) {
        messages.push(currentMessage.trim());
    }

    return messages;
}

/**
 * Ejecuta la auditoría y envía el reporte estructurado por WhatsApp.
 */
async function sendWhatsAppAuditReport({ phone = null, tenant = null } = {}) {
    const targetPhone = phone || (await getWhatsAppRecipientPhone());
    if (!targetPhone) {
        throw new Error('No hay un número de WhatsApp configurado para recibir el reporte.');
    }

    // Obtener datos
    const auditData = await getAuditReportData({ tenant });
    const messageParts = formatWhatsAppReport(auditData);

    const responses = [];
    for (let i = 0; i < messageParts.length; i++) {
        let sentOk = false;
        // 1. Intentar envío prioritario vía Zendy Gateway
        try {
            const zRes = await sendZendyMessage(targetPhone, messageParts[i]);
            responses.push(zRes?.data || { status: 'sent', provider: 'zendy' });
            sentOk = true;
        } catch (zErr) {
            console.warn(`[sendWhatsAppAuditReport] Zendy error parte ${i + 1}:`, zErr.message);
            // Si el error es de conexión no lista, intentar fallback legacy o propagar
            try {
                const payload = getTextMessageInput(targetPhone, messageParts[i]);
                const res = await sendMessage(payload);
                responses.push(res?.data || { status: 'sent', provider: 'meta' });
                sentOk = true;
            } catch (mErr) {
                // Propagar el error descriptivo de Zendy si ambos fallan
                throw new Error(zErr.message || mErr.message);
            }
        }

        // Breve pausa para no saturar si son múltiples partes
        if (messageParts.length > 1 && i < messageParts.length - 1) {
            await new Promise((resolve) => setTimeout(resolve, 800));
        }
    }

    return {
        success: true,
        phone: targetPhone,
        partsSent: messageParts.length,
        totals: auditData.totals,
        alertsCount: auditData.alerts.length,
        timestamp: auditData.timestamp
    };
}

module.exports = {
    getAuditReportData,
    formatWhatsAppReport,
    sendWhatsAppAuditReport,
    getWhatsAppRecipientPhone,
    getWhatsAppRecipientPhones,
    formatPeruDate
};

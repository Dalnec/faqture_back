const pool = require('../db');
const { sendZendyMessage } = require('./zendy.lib');
const { sendMessage, getTextMessageInput } = require('./whatsapp.lib');
const { formatPeruDate } = require('./report.libs');
const { getCreationDate } = require('./creationDate.libs');
const { revertOriginalsOfRejectedCreditNotes } = require('./creditNotes.libs');

/**
 * Traduce el código de tipo de comprobante a nombre legible.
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
 * Obtiene la lista de números telefónicos exclusivos para recibir alertas de comprobantes rechazados.
 * REGLA ESTRICTA: Consulta ÚNICAMENTE 'whatsapp_report_phone_2', 'whatsapp_report_phone_3',
 * 'whatsapp_report_phone_4' y 'whatsapp_report_phone_5'.
 * NUNCA hace fallback a 'whatsapp_report_phone' ni a RECIPIENT_WAID para no mezclar reportes.
 */
async function getRejectedAlertRecipientPhones() {
    try {
        const res = await pool.query(
            `SELECT key, value FROM public.settings 
             WHERE key IN ('whatsapp_report_phone_2', 'whatsapp_report_phone_3', 'whatsapp_report_phone_4', 'whatsapp_report_phone_5') 
               AND active = true 
             ORDER BY key ASC`
        );
        const phones = res.rows
            .map((r) => (r.value ? r.value.trim() : ''))
            .filter((v) => v !== '');

        return [...new Set(phones)];
    } catch (e) {
        console.warn('[getRejectedAlertRecipientPhones] Error consultando settings:', e.message);
    }

    return [];
}

/**
 * Obtiene el número principal exclusivo para alertas de rechazados (compatibilidad).
 */
async function getRejectedAlertRecipientPhone() {
    const phones = await getRejectedAlertRecipientPhones();
    return phones.length > 0 ? phones[0] : null;
}

/**
 * Extrae el código y descripción del error/rechazo de SUNAT de forma limpia y legible.
 */
function extractRejectionReason(responseSend, { withCode = true } = {}) {
    if (!responseSend) return 'Sin detalle de respuesta de SUNAT.';
    try {
        const data = typeof responseSend === 'string' ? JSON.parse(responseSend) : responseSend;
        if (data?.response?.description) {
            const code = withCode && data.response.code ? `Error ${data.response.code}: ` : '';
            return `${code}${data.response.description}`;
        }
        if (data?.message) {
            return String(data.message);
        }
        if (data?.error?.message) {
            return String(data.error.message);
        }
        if (typeof data === 'object') {
            return JSON.stringify(data).slice(0, 300);
        }
        return String(data).slice(0, 300);
    } catch (e) {
        return String(responseSend).slice(0, 300);
    }
}

/**
 * Identificador del sistema emisor de la alerta. Existen dos Faqture (este, el anterior, y uno nuevo) que envían
 * alertas de rechazados a los mismos celulares; este texto permite saber de cuál proviene cada alerta.
 */
const REJECTED_REPORT_SOURCE = 'Reporte del Faqture 1';

/**
 * Días hacia atrás que revisa el barredor (Tarea 8), contados desde que el comprobante LLEGÓ a Faqture (`created`),
 * no desde su fecha de emisión: hay sistemas que envían comprobantes con fechas anteriores y también deben avisarse.
 * Solo acota el barrido para no avisar de golpe los rechazos históricos; el aviso al momento del rechazo no tiene límite.
 */
const REJECTED_LOOKBACK_DAYS = 8;

/**
 * Marca en `whatsapp_notified_rejected.phones` de un rechazo que todavía no se pudo avisar. La cola vive en memoria: si el
 * servidor se reinicia o WhatsApp falla, la Tarea 8 recoge los que sigan con esta marca, sin importar cuándo llegaron.
 * Al enviarse la alerta se reemplaza por los celulares avisados.
 */
const PENDING_MARK = 'PENDIENTE';

/** Deja anotado que hay que avisar este rechazo. No toca los ya avisados y nunca lanza. */
async function markPendingNotification(tenant, id_document) {
    if (!id_document || !tenant || !/^[a-zA-Z0-9_]+$/.test(tenant)) return;
    try {
        // Sin celulares configurados no se anota: al configurarlos saldrían de golpe todos los rechazos acumulados
        const phones = await getRejectedAlertRecipientPhones();
        if (phones.length === 0) return;
        await pool.query(
            `INSERT INTO public.whatsapp_notified_rejected AS w (tenant, id_document, phones)
             VALUES ($1, $2, $3)
             ON CONFLICT (tenant, id_document) DO UPDATE SET phones = EXCLUDED.phones
             WHERE w.phones = 'OMITIDO_VENCIDO'`,
            [tenant, id_document, PENDING_MARK]
        );
    } catch (e) {
        console.error('[markPendingNotification] Error:', e.message);
    }
}

/**
 * Formatea la fecha de emisión. `document.date` guarda la hora de Lima sin zona horaria, por lo que el Date que entrega
 * `pg` solo es correcto en sus componentes locales: con el servidor en UTC, formatPeruDate le restaría 5 horas.
 * (`created` sí es un instante real y se formatea directo con formatPeruDate.)
 */
function formatIssueDate(value) {
    const d = value ? new Date(value) : null;
    if (!d || isNaN(d.getTime())) return formatPeruDate(value);
    // Perú es UTC-5 todo el año
    return formatPeruDate(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 5, d.getMinutes())));
}

/**
 * Formatea el texto de la alerta individual de comprobante rechazado para WhatsApp.
 * Formato: Identificador del sistema, Empresa, Comprobante, Fecha de emisión, Fecha de creación (la informa el sistema emisor), Llegada a Faqture, Cliente, Total y, al final, el motivo de rechazo de SUNAT.
 */
function formatRejectedVoucherAlert({ tenant, company, company_number, doc }) {
    const typeName = getDocumentTypeName(doc?.type);
    const voucherNum = `${doc?.serie || ''}-${String(doc?.numero || '').padStart(8, '0')}`;
    const dateStr = formatIssueDate(doc?.date);
    const creationDate = getCreationDate(doc?.json_format);
    const creationStr = creationDate ? formatPeruDate(creationDate) : 'No informada';
    const arrivalStr = formatPeruDate(doc?.created);
    const amountStr = Number(doc?.amount || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const clientStr = [doc?.customer_number, doc?.customer].filter(Boolean).join(' - ') || 'No especificado';

    return (
        `🚨 ALERTA: COMPROBANTE RECHAZADO SUNAT\n` +
        `📌 ${REJECTED_REPORT_SOURCE}\n\n` +
        `🏢 Empresa:  ${company || tenant}  (RUC: ${company_number || 'N/A'})\n` +
        `📄 Comprobante: ${typeName} ${voucherNum}\n` +
        `📅 Fecha de emisión: ${dateStr}\n` +
        `🛠️ Fecha de creación: ${creationStr}\n` +
        `📥 Llegada a Faqture: ${arrivalStr}\n` +
        `👤 Cliente: ${clientStr}\n` +
        `💰 Total: S/ ${amountStr}\n\n` +
        `${extractRejectionReason(doc?.response_send, { withCode: false })}`
    );
}

// Alias para compatibilidad
const formatRejectedAlert = formatRejectedVoucherAlert;

/**
 * Consulta de alta eficiencia (Regla 13) para obtener comprobantes rechazados ('states = R')
 * recibidos en los últimos REJECTED_LOOKBACK_DAYS días que aún NO hayan sido notificados (ausentes en
 * public.whatsapp_notified_rejected), sin importar su fecha de emisión. Incluye los que la versión anterior
 * descartó por antigüedad ('OMITIDO_VENCIDO') y los que quedaron por avisar (PENDING_MARK), estos sin límite de días.
 */
async function getUnnotifiedRejectedDocuments({ concurrency = 25 } = {}) {
    const companiesRes = await pool.query(
        "SELECT id_company, tenant, company, company_number FROM public.company WHERE state = true ORDER BY company ASC"
    );
    const companies = companiesRes.rows.filter((c) => c.tenant && /^[a-zA-Z0-9_]+$/.test(c.tenant));
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - REJECTED_LOOKBACK_DAYS);

    const pendingNotifications = [];

    // Empresas con avisos por enviar: se revisan aunque no hayan recibido comprobantes recientes
    const pendingRes = await pool.query(
        'SELECT DISTINCT tenant FROM public.whatsapp_notified_rejected WHERE phones = $1',
        [PENDING_MARK]
    );
    const tenantsWithPending = new Set(pendingRes.rows.map((r) => r.tenant));

    for (let i = 0; i < companies.length; i += concurrency) {
        const batch = companies.slice(i, i + concurrency);
        await Promise.all(
            batch.map(async (c) => {
                const t = c.tenant;
                try {
                    // 1. Verificación instantánea por índice primario (<0.5ms)
                    const lastDocRes = await pool.query(
                        `SELECT created FROM ${t}.document ORDER BY id_document DESC LIMIT 1`
                    );
                    if (lastDocRes.rows.length === 0) return;
                    const lastCreated = lastDocRes.rows[0].created ? new Date(lastDocRes.rows[0].created) : null;
                    if (!tenantsWithPending.has(t) && (!lastCreated || lastCreated < cutoffDate)) return;

                    // 2. Extraer rechazados no notificados en la ventana reciente y los que quedaron por avisar
                    const query = `
                        SELECT d.id_document, d.date, d.created, d.type, d.serie, d.numero, 
                               d.customer_number, d.customer, d.amount, d.response_send, d.json_format,
                               d.states
                        FROM ${t}.document d
                        LEFT JOIN public.whatsapp_notified_rejected w 
                               ON w.tenant = $1 AND w.id_document = d.id_document
                              AND w.phones IS DISTINCT FROM 'OMITIDO_VENCIDO'
                        WHERE d.states = 'R'
                          AND (
                                w.phones = $3
                                OR (w.id_document IS NULL AND d.created >= CURRENT_DATE - $2::int)
                          )
                        ORDER BY d.id_document ASC
                    `;
                    const rejRes = await pool.query(query, [t, REJECTED_LOOKBACK_DAYS, PENDING_MARK]);
                    for (const doc of rejRes.rows) {
                        pendingNotifications.push({
                            tenant: t,
                            company: c.company || t,
                            company_number: c.company_number,
                            doc
                        });
                    }
                } catch (e) {
                    // Ignorar esquemas sin tabla document
                }
            })
        );
    }

    return pendingNotifications;
}

// ============================================================================
// COLA DE DESPACHO SECUENCIAL CON ESPACIADO DE 1 MINUTO (ANTI-SPAM / PROTECCIÓN)
// ============================================================================
class RejectedNotificationQueue {
    constructor() {
        this.queue = [];
        this.isProcessing = false;
        this.intervalMs = 60000; // 1 minuto obligatorio entre envíos
    }

    /**
     * Agrega un comprobante a la cola de despacho si no ha sido notificado previamente.
     */
    async enqueue({ tenant, id_document, doc = null, company = null, company_number = null }) {
        if (!tenant || !id_document) return;
        if (!/^[a-zA-Z0-9_]+$/.test(tenant)) return;

        // 1. Verificar idempotencia en BD antes de encolar
        try {
            const check = await pool.query(
                `SELECT 1 FROM public.whatsapp_notified_rejected
                 WHERE tenant = $1 AND id_document = $2
                   AND phones IS DISTINCT FROM 'OMITIDO_VENCIDO' AND phones IS DISTINCT FROM $3`,
                [tenant, id_document, PENDING_MARK]
            );
            if (check.rows.length > 0) {
                return; // Ya fue notificado previamente
            }
        } catch (e) {
            console.error('[RejectedQueue] Error comprobando registro en BD:', e.message);
        }

        // 2. Evitar duplicados en memoria
        const alreadyInQueue = this.queue.some(
            (item) => item.tenant === tenant && item.id_document === id_document
        );
        if (alreadyInQueue) return;

        this.queue.push({ tenant, id_document, doc, company, company_number });
        console.log(`[RejectedQueue] Encolado comprobante rechazado para ${tenant} (ID: ${id_document}). Total en cola: ${this.queue.length}`);

        // Iniciar procesamiento en background si no está corriendo
        if (!this.isProcessing) {
            this.processQueue().catch((err) => {
                console.error('[RejectedQueue] Error procesando cola de rechazados:', err);
            });
        }
    }

    /**
     * Encola una alerta de texto libre (ej. resumen diario rechazado por SUNAT, Tarea 5) en la MISMA cola
     * anti-spam y hacia los MISMOS celulares de alertas de rechazados (whatsapp_report_phone_2..5).
     * La idempotencia (una alerta por ticket) la controla quien llama; aquí solo se evitan duplicados en memoria.
     */
    enqueueText({ key, text }) {
        if (!key || !text) return;
        if (this.queue.some((item) => item.kind === 'text' && item.key === key)) return;
        this.queue.push({ kind: 'text', key, text });
        console.log(`[RejectedQueue] Encolada alerta de texto (${key}). Total en cola: ${this.queue.length}`);
        if (!this.isProcessing) {
            this.processQueue().catch((err) => {
                console.error('[RejectedQueue] Error procesando cola de rechazados:', err);
            });
        }
    }

    /**
     * Despacha una alerta de texto a los celulares de rechazados, con la misma pausa anti-spam de la cola.
     */
    async dispatchText(item) {
        const phones = await getRejectedAlertRecipientPhones();
        if (!phones || phones.length === 0) {
            console.warn(`[RejectedQueue] No hay números configurados para alertas; no se envía la alerta ${item.key}.`);
            return;
        }
        for (let i = 0; i < phones.length; i++) {
            const phone = phones[i];
            try {
                await sendZendyMessage(phone, item.text);
                console.log(`[RejectedNotifier] Alerta ${item.key} enviada a ${phone}`);
            } catch (sendErr) {
                console.warn(`[RejectedNotifier] Error vía Zendy a ${phone} (${item.key}):`, sendErr.message);
                try {
                    await sendMessage(getTextMessageInput(phone, item.text));
                    console.log(`[RejectedNotifier] Alerta ${item.key} enviada vía WhatsApp oficial a ${phone}`);
                } catch (fallbackErr) {
                    console.error(`[RejectedNotifier] Fallback falló a ${phone} (${item.key}):`, fallbackErr.message);
                }
            }
            if (i < phones.length - 1) {
                await new Promise((resolve) => setTimeout(resolve, 2000));
            }
        }
        if (this.queue.length > 0) {
            await new Promise((resolve) => setTimeout(resolve, this.intervalMs));
        }
    }

    /**
     * Procesa la cola secuencialmente con pausas de 1 minuto entre comprobantes rechazados.
     */
    async processQueue() {
        if (this.isProcessing) return;
        this.isProcessing = true;

        while (this.queue.length > 0) {
            const item = this.queue.shift();
            try {
                await this.dispatchItem(item);
            } catch (err) {
                console.error(`[RejectedQueue] Error despachando ${item.tenant} (ID: ${item.id_document}):`, err.message);
            }
        }

        this.isProcessing = false;
    }

    /**
     * Despacha un comprobante rechazado con la información completa requerida (sin motivo de rechazo)
     * y con la pausa obligatoria de 1 minuto (60s) entre envíos.
     */
    async dispatchItem(item) {
        if (item.kind === 'text') return this.dispatchText(item);
        const phones = await getRejectedAlertRecipientPhones();
        if (!phones || phones.length === 0) {
            console.warn('[RejectedQueue] No hay números configurados para alertas de comprobantes rechazados.');
            return;
        }

        // Si no vienen los datos completos del documento, consultarlos de la BD
        let docData = item.doc;
        let companyName = item.company;
        let companyRuc = item.company_number;

        if (!docData || !docData.date || !docData.created || !docData.amount || !docData.customer || !docData.json_format) {
            try {
                const docRes = await pool.query(`
                    SELECT id_document, date, created, type, serie, numero, customer_number, customer, amount, states, response_send, json_format
                    FROM ${item.tenant}.document
                    WHERE id_document = $1
                `, [item.id_document]);
                if (docRes.rows.length === 0) return;
                docData = docRes.rows[0];
            } catch (e) {
                return;
            }
        }

        // El motivo de rechazo siempre se lee de la BD si el doc recibido no lo trae (o está desactualizado)
        if (!docData.response_send) {
            try {
                const rsRes = await pool.query(
                    `SELECT response_send FROM ${item.tenant}.document WHERE id_document = $1`,
                    [docData.id_document || item.id_document]
                );
                if (rsRes.rows.length > 0) docData = { ...docData, response_send: rsRes.rows[0].response_send };
            } catch (e) {}
        }

        if (!companyName || !companyRuc) {
            try {
                const compRes = await pool.query(
                    'SELECT company, company_number FROM public.company WHERE tenant = $1 LIMIT 1',
                    [item.tenant]
                );
                if (compRes.rows.length > 0) {
                    companyName = compRes.rows[0].company || item.tenant;
                    companyRuc = compRes.rows[0].company_number;
                }
            } catch (e) {}
        }

        const messageText = formatRejectedVoucherAlert({
            tenant: item.tenant,
            company: companyName,
            company_number: companyRuc,
            doc: docData
        });

        let anySentSuccessfully = false;
        const notifiedPhones = [];

        for (let i = 0; i < phones.length; i++) {
            const phone = phones[i];
            try {
                await sendZendyMessage(phone, messageText);
                notifiedPhones.push(phone);
                anySentSuccessfully = true;
                console.log(`[RejectedNotifier] Alerta enviada exclusivamente al celular de rechazados (${phone}) para [${companyName}] ${docData.serie}-${docData.numero}`);
            } catch (sendErr) {
                console.warn(`[RejectedNotifier] Error vía Zendy a ${phone}:`, sendErr.message);
                try {
                    const payload = getTextMessageInput(phone, messageText);
                    await sendMessage(payload);
                    notifiedPhones.push(phone);
                    anySentSuccessfully = true;
                    console.log(`[RejectedNotifier] Alerta enviada vía WhatsApp oficial a ${phone} para [${companyName}] ${docData.serie}-${docData.numero}`);
                } catch (fallbackErr) {
                    console.error(`[RejectedNotifier] Fallback falló a ${phone}:`, fallbackErr.message);
                }
            }

            // Pausa preventiva de 2 segundos entre destinatarios para no saturar el canal emisor
            if (i < phones.length - 1) {
                await new Promise((resolve) => setTimeout(resolve, 2000));
            }
        }

        // Si falló el envío en todos los números, NO marcar como notificado
        // para permitir que el barredor periódico (Tarea 8) lo reintente cuando vuelva la conexión
        if (!anySentSuccessfully) {
            console.error(`[RejectedNotifier] No se pudo entregar la alerta a ningún destinatario para ${item.tenant} (${docData.serie}-${docData.numero}). Se reintentará en el próximo ciclo.`);
            return;
        }

        // Marcar en public.whatsapp_notified_rejected para garantizar idempotencia
        try {
            const cleanNumero = Number.isInteger(Number(docData.numero)) ? Number(docData.numero) : null;
            await pool.query(
                `INSERT INTO public.whatsapp_notified_rejected (tenant, id_document, type, serie, numero, phones)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 ON CONFLICT (tenant, id_document) DO UPDATE SET notified_at = NOW(), phones = EXCLUDED.phones,
                    type = EXCLUDED.type, serie = EXCLUDED.serie, numero = EXCLUDED.numero`,
                [
                    item.tenant,
                    docData.id_document,
                    docData.type || null,
                    docData.serie || null,
                    cleanNumero,
                    notifiedPhones.join(', ')
                ]
            );
        } catch (dbErr) {
            console.error('[RejectedNotifier] Error registrando en BD:', dbErr.message);
        }

        // Si quedan más comprobantes rechazados en la cola, esperar 60 segundos (1 minuto) antes de enviar el siguiente
        if (this.queue.length > 0) {
            console.log(`[RejectedNotifier] Quedan ${this.queue.length} comprobantes en cola. Pausa de 60s antes de enviar el siguiente...`);
            await new Promise((resolve) => setTimeout(resolve, this.intervalMs));
        }
    }
}

// Instancia singleton de la cola de notificaciones
const rejectedQueue = new RejectedNotificationQueue();

/**
 * Notificación en tiempo real cuando un comprobante cambia a estado 'R'.
 * Se ejecuta en segundo plano sin retrasar la respuesta HTTP del cliente.
 * `wasRejected`: el documento ya estaba en 'R' (ej. el botón Verificar vuelve a guardar rechazados antiguos); no es un
 * rechazo nuevo y no se avisa. Si su aviso no llegó a salir, lo recoge el barredor de la Tarea 8 (PENDING_MARK).
 */
function enqueueRejectedDocument({ tenant, id_document, doc = null, company = null, company_number = null, wasRejected = false }) {
    // Todo cambio a 'R' pasa por aquí: si era una NC, el comprobante que se marcó A al registrarla vuelve a su estado anterior.
    revertOriginalsOfRejectedCreditNotes(tenant);
    if (wasRejected) return;
    markPendingNotification(tenant, id_document)
        .then(() => rejectedQueue.enqueue({ tenant, id_document, doc, company, company_number }))
        .catch((err) => {
            console.error('[enqueueRejectedDocument] Error:', err.message);
        });
}

/**
 * Alerta de texto libre por WhatsApp a los celulares de rechazados, respetando la cola anti-spam (60s).
 * Usada por la Tarea 5 para avisar resúmenes diarios rechazados por SUNAT.
 */
function enqueueTextAlert({ key, text }) {
    try {
        rejectedQueue.enqueueText({ key, text });
    } catch (err) {
        console.error('[enqueueTextAlert] Error:', err.message);
    }
}

/**
 * Barredor periódico (para Tarea 8):
 * Revisa comprobantes rechazados recientes que no se hayan notificado y los encola.
 */
async function notifyPendingRejectedDocuments({ waitMs = 60000 } = {}) {
    rejectedQueue.intervalMs = waitMs;
    const pending = await getUnnotifiedRejectedDocuments();
    if (!pending || pending.length === 0) {
        return { count: 0, sent: 0 };
    }

    console.log(`[Barredor Tarea 8] Encolando ${pending.length} comprobantes rechazados pendientes de notificación...`);
    for (const item of pending) {
        await rejectedQueue.enqueue({
            tenant: item.tenant,
            id_document: item.doc.id_document,
            doc: item.doc,
            company: item.company,
            company_number: item.company_number
        });
    }

    return { count: pending.length, queued: true };
}

module.exports = {
    getDocumentTypeName,
    getRejectedAlertRecipientPhone,
    getRejectedAlertRecipientPhones,
    extractRejectionReason,
    formatRejectedVoucherAlert,
    formatRejectedAlert,
    getUnnotifiedRejectedDocuments,
    enqueueRejectedDocument,
    enqueueTextAlert,
    notifyPendingRejectedDocuments,
    REJECTED_LOOKBACK_DAYS,
    rejectedQueue
};

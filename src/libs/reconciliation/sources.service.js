const { limaToday } = require('./dates');
const { HttpError } = require('./errors');
const { normalizeTaxId } = require('./documentKey');
const { SalesApiError } = require('./salesApi');
const { SALES_SYSTEMS, normalizeBaseUrl, isHttpUrl, isPublicHttpsUrl, labelSources } = require('./salesSystems');

const UNIQUE_VIOLATION = '23505';
/** Corta un registro automático descontrolado. */
const MAX_COMPANY_SOURCES = 10;

const trimmed = (value) => (typeof value === 'string' ? value.trim() : '');

/** Vista pública: nunca incluye el token, solo sus últimos 4 caracteres. */
const sourceViews = (sources) => labelSources(sources).map((source) => ({
    id: source.id,
    system: source.system,
    label: source.label,
    baseUrl: source.base_url,
    tokenLast4: source.token_last4,
    isActive: source.is_active,
    automatic: source.instance_id !== null,
    lastTestedAt: source.last_tested_at,
    lastTestOk: source.last_test_ok,
    lastTestMessage: source.last_test_message,
}));

const parseConnection = (body, { tokenRequired }) => {
    const system = trimmed(body?.system).toUpperCase();
    const baseUrl = normalizeBaseUrl(trimmed(body?.baseUrl));
    const token = trimmed(body?.token);
    if (!Object.hasOwn(SALES_SYSTEMS, system)) throw new HttpError(400, `El sistema debe ser ${Object.keys(SALES_SYSTEMS).join(', ')}`);
    if (!isHttpUrl(baseUrl) || baseUrl.length > 500) throw new HttpError(400, 'La URL del sistema de venta no es válida');
    if (!token && tokenRequired) throw new HttpError(400, 'Falta el token del sistema de venta');
    if (token && !/^[\x21-\x7e]{16,500}$/.test(token)) throw new HttpError(400, 'El token debe tener entre 16 y 500 caracteres, sin espacios');
    return { system, baseUrl, token };
};

/**
 * Fuente a la que corresponde un aviso automático y si es, con certeza, la misma instalación: por su
 * identificador; si no, por su dirección; y si es la única de ese sistema sin identificar, se supone ella.
 */
const matchSource = (sources, { system, baseUrl, instanceId }) => {
    const ofSystem = sources.filter((source) => source.system === system);
    const same = (instanceId && ofSystem.find((source) => source.instance_id === instanceId))
        || sources.find((source) => source.base_url === baseUrl);
    if (same) return { source: same, certain: true };
    const [only] = ofSystem;
    return ofSystem.length === 1 && !(only.instance_id && instanceId) ? { source: only, certain: false } : null;
};

/**
 * Sistemas de venta de una empresa. Puede tener varios y se leen todos los activos. Al cambiar la URL se
 * exige el token otra vez, para no enviarlo nunca a un destino que no se eligió con él.
 */
const createSourcesService = ({ repository, cipher, fetchPage, isProduction = process.env.NODE_ENV === 'production' }) => {
    const requireCompany = async (companyId) => {
        const company = await repository.findCompany(companyId);
        if (!company) throw new HttpError(404, 'Empresa no encontrada');
        return company;
    };
    const requireSource = async (companyId, id) => {
        const source = await repository.find(companyId, id);
        if (!source) throw new HttpError(404, 'La empresa no tiene ese sistema de venta');
        return source;
    };
    const assertRoom = (sources) => {
        if (sources.length >= MAX_COMPANY_SOURCES) {
            throw new HttpError(409, `La empresa ya tiene ${MAX_COMPANY_SOURCES} sistemas de venta: quite los que no usa`);
        }
    };
    const encrypted = (token) => ({ tokenEncrypted: cipher.encrypt(token), tokenLast4: token.slice(-4) });
    const saveManually = async (save) => {
        try {
            return sourceViews([await save()])[0];
        } catch (error) {
            if (error.code === UNIQUE_VIOLATION) throw new HttpError(409, 'La empresa ya tiene un sistema de venta con esa URL');
            throw error;
        }
    };

    /** Pide las ventas de hoy; que la API falle es un resultado, no una excepción. */
    const probe = async (baseUrl, token) => {
        if (token === null) return { ok: false, message: 'No se pudo leer el token guardado: vuelva a escribirlo' };
        const today = limaToday();
        try {
            const { total } = await fetchPage({ baseUrl, token }, 'SALE', today, today);
            return { ok: true, message: `Conexión correcta: ${total} ventas hoy` };
        } catch (error) {
            if (!(error instanceof SalesApiError)) throw error;
            return { ok: false, message: error.message };
        }
    };
    const probeSource = (source) => probe(source.base_url, cipher.decrypt(source.token_encrypted));

    const list = async (companyId) => {
        await requireCompany(companyId);
        return sourceViews(await repository.list([companyId]));
    };

    const create = async (companyId, body) => {
        await requireCompany(companyId);
        const { system, baseUrl, token } = parseConnection(body, { tokenRequired: true });
        assertRoom(await repository.list([companyId]));
        return saveManually(() => repository.insert(companyId, {
            system, baseUrl, instanceId: null, ...encrypted(token), isActive: body.isActive !== false,
        }));
    };

    const update = async (companyId, id, body) => {
        const current = await requireSource(companyId, id);
        const { system, baseUrl, token } = parseConnection(body, { tokenRequired: false });
        const urlChanged = current.base_url !== baseUrl;
        if (urlChanged && !token) throw new HttpError(400, 'Debe escribir el token al cambiar la URL del sistema de venta');
        return saveManually(() => repository.update(companyId, id, {
            system,
            baseUrl,
            instanceId: current.instance_id,
            ...(token ? encrypted(token) : { tokenEncrypted: current.token_encrypted, tokenLast4: current.token_last4 }),
            isActive: typeof body.isActive === 'boolean' ? body.isActive : current.is_active,
            connectionChanged: urlChanged || !!token || current.system !== system,
        }));
    };

    const remove = async (companyId, id) => {
        await requireSource(companyId, id);
        await repository.remove(companyId, id);
    };

    const test = async (companyId, id) => {
        const source = await requireSource(companyId, id);
        return sourceViews([await repository.saveTest(companyId, id, await probeSource(source)) ?? source])[0];
    };

    const saveRegistration = async (companyId, notice) => {
        const sources = await repository.list([companyId]);
        const match = matchSource(sources, notice);
        let current = match?.source ?? null;

        // Con otra dirección, primero se prueba la guardada: si aún responde, no hubo cambio de dominio.
        if (match && match.source.base_url !== notice.baseUrl) {
            const saved = await probeSource(match.source);
            if (saved.ok && match.certain) {
                await repository.saveTest(companyId, match.source.id, saved);
                return { status: 'UNCHANGED', isActive: match.source.is_active };
            }
            if (saved.ok) current = null;
        }

        const instanceId = notice.instanceId ?? current?.instance_id ?? null;
        const unchanged = current?.system === notice.system && current.base_url === notice.baseUrl
            && current.instance_id === instanceId && cipher.decrypt(current.token_encrypted) === notice.token;
        const result = await probe(notice.baseUrl, notice.token);
        if (unchanged) await repository.saveTest(companyId, current.id, result);
        // Un aviso con la URL o el token mal nunca reemplaza una fuente que funciona.
        if (!result.ok) throw new HttpError(422, result.message);
        if (unchanged) return { status: 'UNCHANGED', isActive: current.is_active };

        const values = {
            system: notice.system, baseUrl: notice.baseUrl, instanceId, ...encrypted(notice.token),
            isActive: current?.is_active ?? true, connectionChanged: true,
        };
        if (!current) assertRoom(sources);
        const saved = (current && await repository.update(companyId, current.id, values)) ?? await repository.insert(companyId, values);
        await repository.saveTest(companyId, saved.id, result);
        return { status: 'REGISTERED', isActive: saved.is_active };
    };

    /**
     * Registro que hace el propio sistema de venta con el token con el que emite. Es idempotente y respeta
     * la fuente que un administrador desactivó.
     */
    const register = async (companyId, body) => {
        const company = await requireCompany(companyId);
        const connection = parseConnection(body, { tokenRequired: true });
        const instanceId = trimmed(body.instanceId) || null;
        if (instanceId && !/^[\w.:-]{8,64}$/.test(instanceId)) throw new HttpError(400, 'instanceId no es válido');
        const ruc = normalizeTaxId(body.ruc);
        if (!ruc) throw new HttpError(400, 'ruc debe tener 11 dígitos');
        if (ruc !== company.taxId) throw new HttpError(409, `El token es de la empresa con RUC ${company.taxId}, no del ${ruc}`);
        if (isProduction && !isPublicHttpsUrl(connection.baseUrl)) {
            throw new HttpError(422, 'La URL debe ser https y con un dominio público');
        }
        const notice = { ...connection, instanceId };
        try {
            return await saveRegistration(companyId, notice);
        } catch (error) {
            if (error.code !== UNIQUE_VIOLATION) throw error;
            return saveRegistration(companyId, notice); // dos avisos a la vez: el otro ya la guardó
        }
    };

    return { list, create, update, remove, test, register };
};

module.exports = { createSourcesService, matchSource };

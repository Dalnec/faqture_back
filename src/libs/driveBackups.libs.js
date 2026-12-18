// Backups de los clientes en la cuenta Google de TSI (OAuth, scope drive.file: solo ve lo que crea).
// El backup del propio panel usa drive.libs.js y no comparte nada con este archivo.
const { google } = require('googleapis');

const CARPETA_RAIZ = 'Backups Faqture Legacy';
const MIME_CARPETA = 'application/vnd.google-apps.folder';
const MIME_BACKUP = 'application/gzip';
const URL_SUBIDA = 'https://www.googleapis.com/upload/drive/v3/files';

let cliente = null;
let carpetaRaiz = null; // promesa compartida: dos clientes a la vez no crean dos carpetas raíz

const driveConfigurado = () => Boolean(
    process.env.DRIVE_OAUTH_CLIENT_ID && process.env.DRIVE_OAUTH_CLIENT_SECRET && process.env.DRIVE_OAUTH_REFRESH_TOKEN
);

const conexion = () => {
    if (!cliente) {
        const auth = new google.auth.OAuth2(process.env.DRIVE_OAUTH_CLIENT_ID, process.env.DRIVE_OAUTH_CLIENT_SECRET);
        auth.setCredentials({ refresh_token: process.env.DRIVE_OAUTH_REFRESH_TOKEN });
        cliente = { auth, drive: google.drive({ version: 'v3', auth }) };
    }
    return cliente;
};

const escapar = (texto) => String(texto).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

const buscar = async (q, fields) => {
    const { data } = await conexion().drive.files.list({
        q: `${q} and trashed = false`, fields: `files(${fields})`, orderBy: 'createdTime', pageSize: 10,
    });
    return data.files[0] || null;
};

const crearCarpeta = async (name, parent) => {
    const { data } = await conexion().drive.files.create({
        requestBody: { name, mimeType: MIME_CARPETA, ...(parent && { parents: [parent] }) }, fields: 'id',
    });
    return data.id;
};

const existeCarpeta = async (fileId) => {
    try {
        const { data } = await conexion().drive.files.get({ fileId, fields: 'trashed' });
        return !data.trashed;
    } catch (error) {
        if (Number(error.code) === 404) return false;
        throw error;
    }
};

const obtenerCarpetaRaiz = async () => {
    if (carpetaRaiz && await existeCarpeta(await carpetaRaiz)) return carpetaRaiz;
    carpetaRaiz = (async () => {
        const existente = await buscar(`name = '${CARPETA_RAIZ}' and mimeType = '${MIME_CARPETA}'`, 'id');
        return existente ? existente.id : crearCarpeta(CARPETA_RAIZ);
    })();
    carpetaRaiz.catch(() => { carpetaRaiz = null; });
    return carpetaRaiz;
};

// Devuelve la carpeta del cliente; la crea si no existe o si alguien la borró en Drive.
const asegurarCarpeta = async (carpetaId, nombre) => {
    if (carpetaId && await existeCarpeta(carpetaId)) return carpetaId;
    return crearCarpeta(nombre, await obtenerCarpetaRaiz());
};

const buscarBackup = (carpetaId, horario) => buscar(
    `'${escapar(carpetaId)}' in parents and appProperties has { key='horario' and value='${Number(horario)}' }`,
    'id, size, md5Checksum'
);

// Abre una subida reanudable. La URL solo sirve para ese archivo y no lleva credenciales de la cuenta.
const abrirSubida = async ({ carpetaId, horario, nombre, tamano }) => {
    const existente = await buscarBackup(carpetaId, horario);
    const respuesta = await conexion().auth.request({
        method: existente ? 'PATCH' : 'POST',
        url: `${URL_SUBIDA}${existente ? `/${existente.id}` : ''}?uploadType=resumable`,
        headers: { 'X-Upload-Content-Type': MIME_BACKUP, 'X-Upload-Content-Length': String(tamano) },
        data: existente
            ? { name: nombre }
            : { name: nombre, parents: [carpetaId], appProperties: { horario: String(horario) } },
    });
    const { headers } = respuesta;
    const url = typeof headers.get === 'function' ? headers.get('location') : headers.location;
    if (!url) throw new Error('Google Drive no devolvió la URL de subida');
    return url;
};

module.exports = { driveConfigurado, asegurarCarpeta, buscarBackup, abrirSubida };

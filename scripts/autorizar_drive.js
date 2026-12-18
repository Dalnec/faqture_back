// Autoriza UNA VEZ la cuenta Google de TSI que guarda los backups. Ejecutar en una PC con navegador:
//   DRIVE_OAUTH_CLIENT_ID=... DRIVE_OAUTH_CLIENT_SECRET=... node scripts/autorizar_drive.js
// Requisitos en Google Cloud: Drive API habilitada, cliente OAuth "App de escritorio" y pantalla de
// consentimiento EN PRODUCCIÓN (en modo "Testing" el token vence a los 7 días).
// Sirve para ambos sistemas: ejecutarlo una vez por cada uno y guardar cada token en su servidor.
require('dotenv').config();
const crypto = require('crypto');
const http = require('http');
const { google } = require('googleapis');

const { DRIVE_OAUTH_CLIENT_ID: id, DRIVE_OAUTH_CLIENT_SECRET: secreto } = process.env;
if (!id || !secreto) {
    console.error('Faltan DRIVE_OAUTH_CLIENT_ID y DRIVE_OAUTH_CLIENT_SECRET');
    process.exit(1);
}

const servidor = http.createServer();
servidor.listen(0, '127.0.0.1', () => {
    const redirect = `http://127.0.0.1:${servidor.address().port}`;
    const auth = new google.auth.OAuth2(id, secreto, redirect);
    const state = crypto.randomBytes(16).toString('hex');
    console.log('Abra esta dirección e inicie sesión con la cuenta Google de TSI:\n');
    console.log(auth.generateAuthUrl({
        access_type: 'offline', prompt: 'consent', scope: ['https://www.googleapis.com/auth/drive.file'], state,
    }), '\n');

    servidor.on('request', async (req, res) => {
        const params = new URL(req.url, redirect).searchParams;
        if (params.get('state') !== state) return res.writeHead(404).end();
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        try {
            if (!params.get('code')) throw new Error(params.get('error') || 'sin código');
            const { tokens } = await auth.getToken(params.get('code'));
            if (!tokens.refresh_token) throw new Error('Google no devolvió refresh_token');
            res.end('Listo. Vuelva a la terminal.');
            console.log('Agregue al .env del servidor (es un secreto, no lo comparta):\n');
            console.log(`DRIVE_OAUTH_CLIENT_ID=${id}\nDRIVE_OAUTH_CLIENT_SECRET=${secreto}`);
            console.log(`DRIVE_OAUTH_REFRESH_TOKEN=${tokens.refresh_token}`);
        } catch (error) {
            res.end('No se pudo autorizar. Vea la terminal.');
            console.error('No se pudo autorizar:', error.message);
            process.exitCode = 1;
        }
        servidor.close();
        servidor.closeIdleConnections();
    });
});

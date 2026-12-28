const crypto = require('crypto');

/** Cifra los tokens de los sistemas de venta (AES-256-GCM) con una clave derivada del secreto del servidor. */
const createTokenCipher = (secret) => {
    const key = Buffer.from(crypto.hkdfSync('sha256', secret, '', 'faqture:reconciliation:sales-token', 32));
    return {
        encrypt(token) {
            const iv = crypto.randomBytes(12);
            const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
            const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
            return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url')).join('.');
        },
        /** Null si no se puede leer (p. ej. cambió JWT_SECRET): hay que volver a escribir el token. */
        decrypt(value) {
            try {
                const [iv, tag, data] = String(value).split('.').map((part) => Buffer.from(part, 'base64url'));
                const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
                decipher.setAuthTag(tag);
                return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
            } catch (error) {
                return null;
            }
        },
    };
};

module.exports = { createTokenCipher };

require('dotenv').config();

// Firma las sesiones del panel. Quien la conozca puede hacerse pasar por cualquier usuario.
const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 32) {
    throw new Error('Falta JWT_SECRET en el .env (mínimo 32 caracteres). Genere uno con: openssl rand -hex 32');
}

module.exports = { SECRET }

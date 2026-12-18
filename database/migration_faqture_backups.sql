-- Instalaciones de faqture-api que pueden subir backups al Google Drive de TSI.
-- Ejecutar en la BD del panel (faqture_back) antes de desplegar.
-- La clave identifica a la instalación: client_id es público y puede repetirse con otra clave.
CREATE TABLE IF NOT EXISTS faqture_backups_clientes (
  id SERIAL PRIMARY KEY,
  client_id VARCHAR(100) NOT NULL,
  clave_hash CHAR(64) NOT NULL,            -- SHA-256 de la clave; los 8 primeros caracteres son la huella
  client_name VARCHAR(200),
  estado VARCHAR(10) NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE', 'APROBADO', 'REVOCADO')),
  carpeta_id VARCHAR(100),                 -- carpeta en Drive
  subido_1_en TIMESTAMPTZ,                 -- última copia verificada del primer horario
  subido_1_bytes BIGINT,
  subido_2_en TIMESTAMPTZ,                 -- última copia verificada del segundo horario
  subido_2_bytes BIGINT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ultimo_contacto TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decidido_en TIMESTAMPTZ,
  decidido_por VARCHAR(100),
  UNIQUE (client_id, clave_hash)
);

CREATE INDEX IF NOT EXISTS idx_faqture_backups_estado ON faqture_backups_clientes(estado);

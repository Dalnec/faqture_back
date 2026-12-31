const pool = require('../db')

//MIGRANDO DESDE EXCEL
const createTenantCompany = async (schema) => {
    try {
        await pool.query(`CREATE SCHEMA IF NOT EXISTS ${schema} AUTHORIZATION faqture`);
        await pool.query(
            `CREATE TABLE ${schema}.document(
                id_document SERIAL,
                created timestamp NOT NULL,
                modified timestamp NOT NULL,
                date timestamp NOT NULL,
                cod_sale VARCHAR(100) NOT NULL,
                type VARCHAR(2),
                serie VARCHAR(5),
                numero bigint NOT NULL,
                customer_number character varying(20) NOT NULL,
                customer character varying(255) NOT NULL,
                amount numeric(10,2) NOT NULL,
                states VARCHAR(1),
                json_format jsonb,
                response_send jsonb,
                response_anulate jsonb,
                id_company bigint,
                external_id VARCHAR(50),
                verified BOOLEAN DEFAULT FALSE,
                PRIMARY KEY (id_document),
                UNIQUE (serie, numero)
            );`
        );
        await pool.query(
            `CREATE INDEX IF NOT EXISTS idx_document_states_rejected ON ${schema}.document (states, verified) WHERE states = 'R';`
        );

        return true

    } catch (error) {
        console.log(error.message);
        return false
    }

};

module.exports = {
    createTenantCompany,
};

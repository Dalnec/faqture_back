// const https = require('https');
// const axios = require('axios');
// [código legacy comentado omitido por brevedad]

const https = require('https');
const axios = require('axios');
const { notifyError } = require('./logger');
const { withoutCreationDate } = require('./creationDate.libs');

class ApiClient {
    constructor(url, token) {
        this.agent = new https.Agent({ rejectUnauthorized: false });
        this.config = {
            method: 'post',
            url,
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            httpsAgent: this.agent,
            timeout: 35000,
            // validateStatus: () => true, // optional: treat all HTTP statuses as resolved
        };
    }

    async sendDocument(data) {
        try {
            // `fecha_de_creacion` es un dato interno de Faqture: el PRO no debe recibirlo
            const response = await axios({ ...this.config, data: withoutCreationDate(data) });
            const res = response?.data ?? null;
            // only delete if shape matches
            if (res && res.data && typeof res.data === 'object') {
                delete res.data.qr;
            }
            return res;
        } catch (error) {
            // Normalize error object
            if (error.response) {
                // Server responded with non-2xx — error esperado, no notificar
                const data = error.response.data ?? {
                    error: 'HTTP_ERROR',
                    message: error.message,
                };

                if (data && typeof data === 'object') {
                    return {
                        ...data,
                        status: data.status ?? error.response.status,
                        statusCode: data.statusCode ?? error.response.status,
                    };
                }

                return {
                    error: 'HTTP_ERROR',
                    status: error.response.status,
                    statusCode: error.response.status,
                    message: data || error.message,
                };
            } else if (error.request) {
                // Request made, no response — problema de red/timeout
                notifyError({
                    type: 'Error API externa - sin respuesta (sendDocument)',
                    error,
                    payload: { url: this.config.url },
                });
                return {
                    error: 'NO_RESPONSE',
                    message: error.message,
                    code: error.code,
                };
            } else {
                notifyError({
                    type: 'Error API externa - configuración de request (sendDocument)',
                    error,
                    payload: { url: this.config.url },
                });
                return {
                    error: 'REQUEST_SETUP_ERROR',
                    message: error.message,
                };
            }
        }
    }

    async getDocumentRecord(urlOrId) {
        try {
            const finalUrl = String(urlOrId).startsWith('http')
                ? urlOrId
                : `${this.config.url.replace(/\/+$/, '')}/record/${urlOrId}`;
            const response = await axios({
                ...this.config,
                method: 'get',
                url: finalUrl,
                timeout: 15000,
            });
            return response?.data ?? null;
        } catch (error) {
            return null;
        }
    }

    async getListDocumentByDate(url) {
        try {
            const response = await axios({
                ...this.config,
                method: 'get',
                url,
            });
            return response?.data ?? null;
        } catch (error) {
            if (error.response) {
                const data = error.response.data ?? {
                    error: 'HTTP_ERROR',
                    message: error.message,
                };

                if (data && typeof data === 'object') {
                    return {
                        ...data,
                        status: data.status ?? error.response.status,
                        statusCode: data.statusCode ?? error.response.status,
                    };
                }

                return {
                    error: 'HTTP_ERROR',
                    status: error.response.status,
                    statusCode: error.response.status,
                    message: data || error.message,
                };
            } else if (error.request) {
                notifyError({
                    type: 'Error API externa - sin respuesta (getListDocumentByDate)',
                    error,
                    payload: { url },
                });
                return {
                    error: 'NO_RESPONSE',
                    message: error.message,
                    code: error.code,
                };
            } else {
                notifyError({
                    type: 'Error API externa - configuración de request (getListDocumentByDate)',
                    error,
                    payload: { url },
                });
                return {
                    error: 'REQUEST_SETUP_ERROR',
                    message: error.message,
                };
            }
        }
    }
}

module.exports = { ApiClient };

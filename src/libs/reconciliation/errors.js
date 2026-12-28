/** Error con código HTTP que se responde tal cual. Su mensaje nunca lleva tokens ni credenciales. */
class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

/** Motivo de una corrida fallida que se muestra tal cual al administrador. */
class RunError extends Error {}

module.exports = { HttpError, RunError };

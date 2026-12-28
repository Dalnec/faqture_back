const { formatDateISO } = require('../sunatValidation.libs');

const DAY_MS = 86400000;
const time = (date) => Date.parse(`${date}T00:00:00Z`);

/** Hoy en Lima, YYYY-MM-DD. */
const limaToday = () => formatDateISO(new Date());

/** Fecha que existe de verdad (no 2026-02-31), YYYY-MM-DD. */
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value))
    && !Number.isNaN(time(value)) && new Date(time(value)).toISOString().slice(0, 10) === value;

const addDays = (date, days) => new Date(time(date) + days * DAY_MS).toISOString().slice(0, 10);

/** Días del rango, contando los dos extremos. */
const countDays = (from, to) => (time(to) - time(from)) / DAY_MS + 1;

const listDays = (from, to) => Array.from({ length: countDays(from, to) }, (_, i) => addDays(from, i));

module.exports = { limaToday, isDate, addDays, countDays, listDays };

/**
 * Montos como texto decimal exacto. Se opera con enteros (BigInt) para no arrastrar los errores de
 * redondeo de Number: 0.1 + 0.2 debe dar 0.3 al comparar contra la tolerancia.
 */
const SCALE = 20;
const UNIT = 10n ** BigInt(SCALE);
const CENT = UNIT / 100n;
const PATTERN = /^([+-]?)(\d+)(?:\.(\d*))?$/;

/** Texto decimal → entero escalado. Lanza si no es un número: valide antes con `parseAmount`. */
const toUnits = (value) => {
    const [, sign, integer, fraction = ''] = PATTERN.exec(value);
    const units = BigInt(integer) * UNIT + BigInt(fraction.slice(0, SCALE).padEnd(SCALE, '0'));
    return sign === '-' ? -units : units;
};

const abs = (units) => (units < 0n ? -units : units);

const toText = (units) => {
    const magnitude = abs(units);
    const fraction = String(magnitude % UNIT).padStart(SCALE, '0').replace(/0+$/, '');
    return `${units < 0n ? '-' : ''}${magnitude / UNIT}${fraction ? `.${fraction}` : ''}`;
};

/** Con dos decimales, redondeando la mitad hacia afuera (como en los totales de los comprobantes). */
const toFixed2 = (units) => {
    const cents = (abs(units) + CENT / 2n) / CENT;
    const sign = units < 0n && cents > 0n ? '-' : '';
    return `${sign}${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
};

/** Monto sin ceros de más ('10.50' → '10.5'). Null si falta o no es un número. */
const parseAmount = (value) => {
    const text = String(value ?? '').trim();
    return PATTERN.test(text) ? toText(toUnits(text)) : null;
};

module.exports = { toUnits, toText, toFixed2, parseAmount, abs };

// The string formats the API uses, from Node built-ins. No format package is installed.
import net from 'node:net';

function validDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1) return false;
  const last = new Date(0);
  last.setUTCFullYear(year, month, 0);
  return day <= last.getUTCDate();
}
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:[Zz]|[+-](\d{2}):(\d{2}))$/;
const LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}$/;
const DOMAIN = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export const FORMATS = Object.freeze({
  date(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    return m !== null && validDate(Number(m[1]), Number(m[2]), Number(m[3]));
  },
  'date-time'(v) {
    const m = DATE_TIME.exec(v);
    if (m === null) return false;
    const [, y, mo, d, h, mi, s, oh, om] = m;
    return (
      validDate(Number(y), Number(mo), Number(d)) &&
      +h <= 23 &&
      +mi <= 59 &&
      +s <= 60 &&
      (oh === undefined || (+oh <= 23 && +om <= 59))
    );
  },
  uuid: (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
  email(v) {
    const at = v.lastIndexOf('@');
    const local = v.slice(0, at);
    return (
      v.length <= 254 && at > 0 && LOCAL.test(local) && !/^\.|\.$|\.\./.test(local) && DOMAIN.test(v.slice(at + 1))
    );
  },
  uri: (v) => v.length <= 2048 && /^[a-z][a-z0-9+.-]*:\S+$/i.test(v) && URL.canParse(v),
  ipv4: (v) => net.isIPv4(v),
  ipv6: (v) => !v.includes('%') && net.isIPv6(v),
});

export const addFormats = (ajv) => {
  for (const [name, validate] of Object.entries(FORMATS)) ajv.addFormat(name, { type: 'string', validate });
};

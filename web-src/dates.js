// One way to write a day ("Dec 29", with the year when it is not this one) and
// one to write a moment. The words are the app's; the clock is the reader's.
const parse = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value);
  // A day alone is that day here; a server time without an offset is UTC.
  const date = new Date(typeof value !== "string" ? value
    : !text.includes("T") ? `${text.slice(0, 10)}T00:00`
      : /[zZ]$|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
};

export function shortDate(value, now = new Date()) {
  const date = parse(value);
  if (!date) return "";
  return date.toLocaleDateString("en", { month: "short", day: "numeric", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

const { hourCycle } = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions();
export function shortMoment(value, now) {
  const date = parse(value);
  return date ? `${shortDate(value, now)}, ${date.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hourCycle })}` : "";
}

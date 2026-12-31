// The player's day starts when reviews fall due (core/sr_config.py), so a late
// night still counts for the evening it began.
const DAY_STARTS_AT_HOUR = 4;

export function localDateString(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getHours() < DAY_STARTS_AT_HOUR ? 1 : 0));
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function msLeftToday(now = new Date()) {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (now.getHours() < DAY_STARTS_AT_HOUR ? 0 : 1), DAY_STARTS_AT_HOUR);
  return next - now;
}

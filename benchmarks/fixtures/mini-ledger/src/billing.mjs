// Monthly subscription billing cycle helper.

export function nextBillingDate(isoDate, anchorDay) {
  const [year, month, day] = isoDate.split("-").map(Number);
  const dt = new Date(year, month - 1, anchorDay ?? day);
  dt.setMonth(dt.getMonth() + 1);
  return dt.toISOString().slice(0, 10);
}

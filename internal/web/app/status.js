// ---------- open / closed labels, today only, kept current while the page is open ----------

function refreshStatus() {
  if (!isToday) return;
  if (leavePastDay()) return;
  for (const card of cards) {
    const label = card.querySelector('[data-status]');
    if (!label) continue;
    const closes = closingTime(card.dataset.hours);
    label.hidden = false;
    label.className = `status ${closes ? 'open' : 'closed'}`;
    setText(label, closes ? 'open' : 'closed');
    if (closes) {
      const left = minutesLeft(closes);
      label.dataset.minutes = left; // as shown, see the way into the Informatiker mode
      label.append(` · ${mode() ? 'TTL ' : ''}${timeLeft(left)}`);
    }
  }
  if (settings.open === true) apply();
}

// A page showing today can stay open past midnight: phones resume tabs without reloading
// them, and bring pages back from the back/forward cache. Once its day has passed, go to the
// current menus. Offline, yesterday's menus beat an error page: wait for the connection.
function leavePastDay() {
  if (!isToday || body.dataset.date === zurichDate() || offlineNow()) return false;
  location.replace('/');
  return true;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') leavePastDay();
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) leavePastDay();
});
window.addEventListener('online', leavePastDay);

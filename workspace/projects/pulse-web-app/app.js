let tasks = 3;
const counterEl = document.getElementById('counter-val');
const statusEl = document.getElementById('status-val');

document.getElementById('btn-increment')?.addEventListener('click', () => {
  tasks += 1;
  if (counterEl) counterEl.textContent = String(tasks);
  if (statusEl) statusEl.textContent = tasks > 5 ? 'High Load' : 'Nominal';
});

document.getElementById('btn-reset')?.addEventListener('click', () => {
  tasks = 3;
  if (counterEl) counterEl.textContent = String(tasks);
  if (statusEl) statusEl.textContent = 'Ready';
});

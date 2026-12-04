'use strict';
document.getElementById('register').addEventListener('click', async () => {
  const button = document.getElementById('register');
  const status = document.getElementById('status');
  button.disabled = true;
  status.textContent = 'Registering your account…';
  try {
    const session = await fetch('/api/', { headers: { 'x-csrf-token': 'Fetch' }, cache: 'no-store' });
    const csrf = session.headers.get('x-csrf-token');
    if (!session.ok || !csrf || csrf === 'Required') throw new Error('session');
    const response = await fetch('/api/registerIdentity', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrf }, body: '{}', cache: 'no-store'
    });
    if (!response.ok) throw new Error('registration');
    status.textContent = 'Your SAP account is registered. An administrator can now review your access.';
  } catch {
    status.textContent = 'Registration could not be completed. Sign in again with your SAP account and retry.';
    button.disabled = false;
  }
});

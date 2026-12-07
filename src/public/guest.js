const invitation = location.hash.slice(1);
const form = document.querySelector('#guest-form');
const url = document.querySelector('#guest-url');
const submit = form.querySelector('button');
const feedback = document.querySelector('#guest-feedback');
const room = document.querySelector('#guest-room');

async function request(path, body) {
  const headers = { Authorization: `Bearer ${invitation}` };
  if (body) headers['Content-Type'] = 'application/json';
  try {
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (response.status === 401) form.hidden = true;
    if (!response.ok) {
      feedback.textContent = result.error;
      return null;
    }
    return result;
  } catch {
    feedback.textContent = 'Couldn’t reach Hearth. Check that you’re on the same network and try again.';
    return null;
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  submit.disabled = true;
  feedback.textContent = '';
  const result = await request('/api/guest/queue', { url: url.value.trim() });
  if (result) {
    feedback.textContent = result.duplicate ? 'That link is already in the queue.' : 'Added to the queue.';
    if (!result.duplicate) form.reset();
  }
  submit.disabled = false;
});

if (!/^[A-Za-z0-9_-]{32}$/.test(invitation)) {
  feedback.textContent = 'Scan a Guest QR from a paired phone to join the queue.';
} else {
  // Keep the form available if the network drops again between scanning and submitting.
  form.hidden = false;
  const status = await request('/api/guest');
  if (status) {
    room.textContent = status.hostName;
    room.hidden = false;
    feedback.textContent = '';
  }
}

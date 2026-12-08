const { ipcRenderer } = require('electron');

const origin = location.origin;
let credentials = null;
let observer = null;

function fillSavedPassword() {
  if (!credentials || credentials.length !== 1) return false;
  const form = Array.from(document.forms).find((candidate) => candidate.querySelector('input[type="password"]'));
  if (!form) return false;

  const passwordInput = form.querySelector('input[type="password"]');
  if (!passwordInput || passwordInput.value) return false;

  const inputs = Array.from(form.querySelectorAll('input:not([type="password"]):not([type="hidden"])'));
  const usernameInput = inputs.find((input) => input.autocomplete === 'username') ||
    inputs.find((input) => input.type === 'email') ||
    inputs.find((input) => /user|email|login/i.test(input.name + ' ' + input.id)) ||
    inputs.find((input) => input.type === 'text');
  if (usernameInput && usernameInput.value && usernameInput.value !== credentials[0].username) return false;
  const setValue = (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  if (usernameInput && !usernameInput.value) setValue(usernameInput, credentials[0].username);
  setValue(passwordInput, credentials[0].password);
  return true;
}

function loadSavedPasswords() {
  if (!/^https:$/.test(location.protocol) || !origin || origin === 'null') return;
  ipcRenderer.invoke('get-webview-passwords', origin).then((saved) => {
    credentials = Array.isArray(saved) ? saved : [];
    if (credentials.length !== 1 && observer) observer.disconnect();
    if (fillSavedPassword() && observer) observer.disconnect();
  }).catch((error) => console.error('Could not load saved passwords:', error));
}

document.addEventListener('submit', (event) => {
  if (!/^https:$/.test(location.protocol)) return;
  const form = event.target;
  if (!form || !form.querySelectorAll) return;

  const passwordInput = form.querySelector('input[type="password"]');
  if (!passwordInput || !passwordInput.value) return;
  const inputs = Array.from(form.querySelectorAll('input:not([type="password"]):not([type="hidden"])'));
  const usernameInput = inputs.find((input) => input.autocomplete === 'username') ||
    inputs.find((input) => input.type === 'email') ||
    inputs.find((input) => /user|email|login/i.test(input.name + ' ' + input.id)) ||
    inputs.find((input) => input.type === 'text');

  ipcRenderer.sendToHost('password-form-submit', {
    origin,
    username: usernameInput ? usernameInput.value : '',
    password: passwordInput.value
  });
}, true);

let lookupStarted = false;
let fillScheduled = false;

function startPasswordLookup() {
  if (lookupStarted) return;
  lookupStarted = true;
  if (!/^https:$/.test(location.protocol) || !origin || origin === 'null') return;

  observer = new MutationObserver(() => {
    if (fillScheduled) return;
    fillScheduled = true;
    setTimeout(() => {
      fillScheduled = false;
      if (fillSavedPassword() && observer) observer.disconnect();
    }, 250);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  loadSavedPasswords();
}

document.addEventListener('DOMContentLoaded', startPasswordLookup, { once: true });
if (document.readyState !== 'loading') startPasswordLookup();

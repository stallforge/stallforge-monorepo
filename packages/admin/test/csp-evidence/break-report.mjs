// Reports whether the deliberate inline script ran and how many policy violations fired.
const violations = [];
document.addEventListener('securitypolicyviolation', (event) => {
  violations.push(event.violatedDirective);
});
await new Promise((resolve) => setTimeout(resolve, 200));
document.getElementById('out').textContent = JSON.stringify({
  violations: violations.length,
  broke: window.__broke === true,
});

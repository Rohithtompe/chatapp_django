// Light client-side validation for login/register forms (server validates again).
(function () {
  var form = document.getElementById('authForm');
  if (!form) return;
  form.addEventListener('submit', function (e) {
    var msgs = [];
    var f = form.elements;
    if (f.username && !/^[A-Za-z0-9_]{3,30}$/.test(f.username.value.trim())) msgs.push('Username must be 3-30 characters (letters, numbers, underscore).');
    if (f.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.value.trim())) msgs.push('Enter a valid email address.');
    if (f.password2) {
      if (f.password.value.length < 6) msgs.push('Password must be at least 6 characters.');
      if (f.password.value !== f.password2.value) msgs.push('Passwords do not match.');
    }
    if (f.identity && (!f.identity.value.trim() || !f.password.value)) msgs.push('Enter your username/email and password.');
    if (msgs.length) {
      e.preventDefault();
      var old = form.parentNode.querySelectorAll('.alert.js');
      old.forEach(function (n) { n.remove(); });
      msgs.forEach(function (m) {
        var d = document.createElement('div');
        d.className = 'alert js';
        d.textContent = m;
        form.parentNode.insertBefore(d, form);
      });
    }
  });
})();

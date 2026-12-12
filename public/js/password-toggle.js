// Nút hiện/ẩn mật khẩu cho mọi ô <input type="password"> (trang học sinh và trang GVCN).
// File độc lập: chỉ cần nạp bằng <script src="/js/password-toggle.js" defer></script>.
(() => {
  const EYE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6C3.9 8.4 2 12 2 12s3.6 7 10 7a10.4 10.4 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';

  const style = document.createElement('style');
  style.textContent = `
    .pw-wrap{position:relative;display:block}
    .pw-wrap>input{width:100%;padding-right:44px!important;box-sizing:border-box}
    .pw-toggle{position:absolute;top:50%;right:6px;transform:translateY(-50%);width:34px;height:34px;display:grid;place-items:center;border:0;border-radius:9px;background:transparent;color:#7d8b84;cursor:pointer;padding:0}
    .pw-toggle:hover{background:#eef3ef;color:#3d6656}
    .pw-toggle:focus-visible{outline:3px solid rgba(80,126,107,.35);outline-offset:1px}
    .pw-toggle svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
    .pw-wrap>input::-ms-reveal,.pw-wrap>input::-ms-clear{display:none}`;
  document.head.appendChild(style);

  function setVisible(input, button, visible) {
    input.type = visible ? 'text' : 'password';
    button.innerHTML = visible ? EYE_OFF : EYE;
    button.setAttribute('aria-pressed', String(visible));
    button.setAttribute('aria-label', visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu');
    button.title = visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu';
  }

  function enhance(input) {
    if (input.dataset.pwToggle) return;
    input.dataset.pwToggle = '1';
    const wrap = document.createElement('span');
    wrap.className = 'pw-wrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pw-toggle';
    wrap.appendChild(button);
    setVisible(input, button, false);
    button.addEventListener('click', event => {
      event.preventDefault();
      const start = input.selectionStart, end = input.selectionEnd;
      setVisible(input, button, input.type === 'password');
      input.focus();
      try { input.setSelectionRange(start, end); } catch {}
    });
    // Ẩn lại mật khẩu khi form được gửi hoặc reset (tránh lộ khi quay lại màn hình đăng nhập).
    const form = input.form;
    if (form) {
      form.addEventListener('submit', () => setVisible(input, button, false));
      form.addEventListener('reset', () => setVisible(input, button, false));
    }
  }

  function init() { document.querySelectorAll('input[type="password"]').forEach(enhance); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

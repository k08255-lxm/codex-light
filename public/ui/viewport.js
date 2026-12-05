// Phone viewport: keep the composer above the on-screen keyboard and expose its state to CSS.
// Uses visualViewport where available; no polling, no layout reads outside resize events.
export function watchKeyboard(window, root, { threshold = 120 } = {}) {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  const update = () => {
    const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
    const open = covered > threshold;
    // A modal side chat sizes itself above the keyboard. Keep the underlying
    // conversation at its reading width and height while that keyboard closes.
    const sideSheet = open && (root.querySelector('.side-chat-sheet[open]') ||
      (root.dataset.keyboard === 'side-chat' && !root.querySelector('#prompt:focus')));
    root.dataset.keyboard = open ? (sideSheet ? 'side-chat' : 'open') : 'closed';
    root.style.setProperty('--keyboard-inset', open ? `${Math.round(covered)}px` : '0px');
  };
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
  update();
  return () => { viewport.removeEventListener('resize', update); viewport.removeEventListener('scroll', update); };
}

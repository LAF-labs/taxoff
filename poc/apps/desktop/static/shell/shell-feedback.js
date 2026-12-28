import { btn, h } from './shell-views.js';
import { actions, checkRow, pickModal } from './shell-ui.js';

const NOTE_MAX = 2000;
export const FEEDBACK_DONE = {
  sent: '보냈어요. 고마워요',
  signed_out: '로그인한 뒤에 보낼 수 있어요',
  limited: '조금 뒤에 다시 보내 주세요',
  retry: '보내지 못했어요. 잠시 뒤 다시 해 주세요',
  failed: '보내지 못했어요',
};

export function createFeedback({ call, toast, rerender }) {
  let preview = null;
  let s = null;

  const close = () => {
    s = null;
    rerender();
  };

  async function send() {
    const mine = s;
    const note = mine.input.value.trim();
    if (!note || mine.busy) return mine.input.focus();
    mine.busy = true;
    mine.sendBtn.disabled = true;
    const r = await call('feedback.send', { note, shot: mine.shot, logs: mine.logs }).catch(() => ({ result: 'failed' }));
    toast(FEEDBACK_DONE[r.result] ?? FEEDBACK_DONE.failed, r.result === 'sent' ? 'done' : 'note');
    if (r.result === 'sent') return s === mine ? close() : undefined;
    mine.busy = false;
    mine.sendBtn.disabled = false;
  }

  function build() {
    const input = h('textarea', { class: 'fb-note', maxlength: String(NOTE_MAX), 'aria-label': '의견', placeholder: '불편한 점이나 바라는 점을 적어 주세요', 'data-focus': '' });
    const sendBtn = btn('보내기', () => void send(), 'sx-btn-primary', { 'data-act': 'feedback-send' });
    s = { input, sendBtn, shot: false, logs: true, busy: false, el: null };
    s.el = pickModal(
      { id: 'feedback', title: '의견 보내기', onClose: close, attrs: { class: 'is-md', 'data-feedback': '' }, trap: true },
      input,
      h(
        'div',
        {},
        preview ? checkRow('보던 화면 같이 보내기', false, (v) => (s.shot = v), h('img', { class: 'fb-shot', src: preview, alt: '' }), { 'data-feedback-opt': 'shot' }) : null,
        checkRow('앱 기록 같이 보내기', true, (v) => (s.logs = v), null, { 'data-feedback-opt': 'logs' }),
      ),
      actions(sendBtn, btn('취소', close, 'sx-btn-quiet', { 'data-act': 'feedback-cancel' })),
    );
  }

  return {
    async capture() {
      preview = await call('feedback.capture').then((r) => r?.preview ?? null, () => null);
    },
    open() {
      build();
      rerender();
    },
    modal: () => s?.el ?? null,
    close,
  };
}

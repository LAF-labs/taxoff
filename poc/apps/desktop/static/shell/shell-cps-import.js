/** 홈택스 거래처 가져오기(처음 설정의 거래처 단계, 거래처 화면의 [홈택스에서 가져오기]). 상태 한 벌은 셸이 들고(get, put) 여기서는 차례만 정한다 */
export const CPS_ASK = { state: 'ask', names: [], total: 0, kept: 0, error: null, reqId: null, busy: false };
export const CPS_FAILED = '거래처를 가져오지 못했어요. 거래처 화면에서 다시 해 주세요';
/** 이번에 새로 들어온 곳만 센다. 장부에 이미 있던 거래처는 가져온 수에 넣지 않는다 */
const importedText = (fresh, all) => (fresh.length ? `홈택스 거래처 ${fresh.length}곳을 가져왔어요` : all.length ? '새로 가져온 거래처가 없어요' : '홈택스에 등록한 거래처가 없어요');

export function createCpsImport({ call, errText, toast, get, put, redraw, moveOn, reportBusy, listShown }) {
  const set = (patch) => {
    put({ ...(get() ?? CPS_ASK), ...patch });
    redraw();
  };
  const working = () => get()?.state === 'working';
  /** 뒤에서 받던 것이 끝났다. 폼은 이미 지나갔으니 토스트로만 알린다 */
  const backgroundEnd = (msg) => {
    put(null);
    if (msg) toast(msg);
    listShown();
  };
  /**
   * 거래처 목록을 다 받은 뒤 장부를 읽어 알린다. 진행 알림(sync)과 받기 끝(start)이 둘 다 부르므로 먼저 부른 쪽 하나만 읽는다.
   * 받기 끝이 이 읽기보다 먼저 와도 실패로 덮지 않는다.
   */
  async function read() {
    if (get().reading) return;
    put({ ...get(), reading: true });
    const bg = get().background;
    const had = new Set(get().had);
    const list = await call('counterparties.list').catch(() => null);
    if (!working()) return;
    const fresh = list?.filter((c) => !had.has(c.id));
    if (bg) return backgroundEnd(list ? importedText(fresh, list) : CPS_FAILED);
    if (!list) return set({ state: 'ask', error: 'failed', reading: false });
    set({ state: 'done', total: fresh.length, kept: list.length - fresh.length, names: fresh.slice(0, 4).map((c) => c.name), reading: false });
  }

  return {
    ask: async () => ({ ...CPS_ASK, remembered: (await call('certMemory.status', {})).remembered }),
    async start(askPw, cert) {
      if (working() || get()?.busy) return;
      const reqId = get()?.reqId ?? null;
      set({ busy: true });
      /** 가져오기 전 장부의 거래처. 끝난 뒤 새로 생긴 곳만 센다. 비밀번호를 물어 이어 갈 때는 처음 적어 둔 것을 쓴다 */
      const had = get().had ?? (await call('counterparties.list').then((list) => list.map((c) => c.id), () => null));
      if (!had) return set({ state: 'ask', error: 'failed', busy: false });
      try {
        if (reqId) {
          await call('secret.answer', { reqId });
          return set({ state: 'working', error: null, reqId: null, busy: false, reading: false, had });
        }
        if (askPw) await call('certMemory.save', {});
      } catch (e) {
        return set({ state: 'ask', error: errText(e) === 'empty' ? 'empty' : 'failed', busy: false });
      }
      set({ state: 'working', error: null, reqId: null, busy: false, background: !!cert, reading: false, had });
      const run = call('bank.reportSync', {}).catch(() => null);
      if (cert) await moveOn();
      const r = await run;
      if (r?.result === 'busy' && reportBusy()) return;
      if (!working()) return;
      if (r?.result === 'done') return read();
      if (get().background) return backgroundEnd(r?.result === 'yielded' ? null : CPS_FAILED);
      set({ state: 'ask', error: r?.result === 'yielded' ? null : r?.result === 'no_password' ? 'password' : 'failed' });
    },
    async sync(p) {
      if (!working()) return;
      const k = p?.kinds?.find((x) => x.kind === 'partner_list');
      if (!k || k.done < 1) return;
      if (k.failed > 0) return get().background ? backgroundEnd(CPS_FAILED) : set({ state: 'ask', error: 'failed' });
      return read();
    },
    secret(ev) {
      if (ev.state === 'open') return set({ state: 'ask', error: ev.wrong ? 'password' : null, reqId: ev.reqId });
      if (get()?.reqId === ev.reqId) set({ reqId: null });
    },
  };
}

/** p를 기다린다. stop이 오면 p가 끝나기를 기다리지 않고 바로 stopped를 준다(p의 뒤늦은 오류는 버린다). */
export function untilStop<T>(p: Promise<T>, stop: AbortSignal | undefined, stopped: T): Promise<T> {
  if (!stop) return p;
  return new Promise<T>((resolve, reject) => {
    const on = () => resolve(stopped);
    if (stop.aborted) on();
    else stop.addEventListener('abort', on, { once: true });
    void p.then(resolve, reject).finally(() => stop.removeEventListener('abort', on));
  });
}

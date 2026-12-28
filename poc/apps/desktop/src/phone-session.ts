import { CAP, fitPhoneCopy, type Channel, type CmdRunBody, type DocWantBody, type Envelope, type GateRefreshBody, type GateResponseBody, type PhoneCopyBody, type PxAckBody, type PxEnrollBody } from '@sax/remote';
import type { DocPush } from './doc-push.ts';
import type { PhoneSessionHook } from './phone-link.ts';
import type { GateSink, PhoneGate } from './phone-gate.ts';
import type { CmdResumeBody, PhoneIssue, PhoneSink } from './phone-issue.ts';
import type { RemoteFeature } from './remote-kill.ts';

export const SESSION_CAPS: readonly string[] = Object.freeze([CAP.issue, CAP.issueV2, CAP.copy, CAP.sync, CAP.issued, CAP.book, CAP.amend, CAP.docs, CAP.prefs]);
export const APPROVE_CAPS: readonly string[] = Object.freeze([CAP.approve, CAP.approveAndroid]);

interface PhoneSessionOptions {
  issue: PhoneIssue;
  copy: (pairId: string, want: { issued: boolean; issuedFrom?: boolean; amend?: boolean; report: boolean; reportV2?: boolean; reportV3?: boolean; reportV4?: boolean; reportV5?: boolean; reportV6?: boolean; reportV7?: boolean; moneyV2?: boolean; tel?: boolean; prefs?: boolean; inbox?: boolean }) => Promise<PhoneCopyBody>;
  approve?: {
    gate: PhoneGate;
    enroll: (pairId: string, body: PxEnrollBody) => Promise<PxAckBody>;
  };
  docs?: DocPush;
  /** 서명 정책 킬스위치(D08 §9.8): query는 폰 사본, file_offer는 문서 보내기, remote_irreversible은 폰 승인. */
  allows: (f: RemoteFeature) => boolean;
  log?: (name: string, data?: Record<string, string | number | boolean>) => void;
}

type Sink = PhoneSink & GateSink;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function sinkFor(ch: Channel, peerCaps: ReadonlySet<string>): Sink {
  if (peerCaps.has(CAP.sync)) return ch as unknown as Sink;
  return {
    send(type: string, body: object): unknown {
      if (type === 'gate.resolved') return undefined;
      if (type === 'run.event' && 'rev' in body) {
        const rest = { ...(body as { rev?: number }) };
        delete rest.rev;
        return ch.send(type, rest as never);
      }
      return ch.send(type as never, body as never);
    },
  } as Sink;
}

export function phoneSession(o: PhoneSessionOptions): PhoneSessionHook {
  const caps = new WeakMap<Channel, ReadonlySet<string>>();
  const sinks = new WeakMap<Channel, Sink>();
  const log = o.log ?? (() => {});
  const live = new Map<string, Channel>();
  const approves = (ch: Channel) => !!o.approve && !!caps.get(ch)?.has(CAP.approve) && o.allows('remote_irreversible');
  const sendCopy = async (pairId: string, ch: Channel, have: ReadonlySet<string>): Promise<void> => {
    const body = await o.copy(pairId, { issued: have.has(CAP.issued), issuedFrom: have.has(CAP.issuedV2), amend: have.has(CAP.amend), report: have.has(CAP.report), reportV2: have.has(CAP.reportV2), reportV3: have.has(CAP.reportV3), reportV4: have.has(CAP.reportV4), reportV5: have.has(CAP.reportV5), reportV6: have.has(CAP.reportV6), reportV7: have.has(CAP.reportV7), moneyV2: have.has(CAP.moneyV2), tel: have.has(CAP.cpTel), prefs: have.has(CAP.prefs), inbox: have.has(CAP.inbox) });
    const fit = fitPhoneCopy(body, { pairId, from: 'desktop', seq: 0xffffffff }, have.has(CAP.issuedV2));
    if (!fit) {
      log('main.phone_copy', { result: 'too_large' });
      return;
    }
    if (ch.closed) return;
    ch.send('phone.copy', fit.body);
    log('main.phone_copy', { result: 'sent', counterparties: fit.body.counterparties.length, dropped: fit.dropped, money: !!fit.body.money, issued: fit.body.issued?.length ?? -1, report: !!fit.body.report });
  };
  /** 폰이 맡긴 일 하나: 거래처나 설정을 저장했으면 바뀐 사본을 같은 연결로 바로 보낸다(ADR-066). */
  const runCmd = async (pairId: string, ch: Channel, body: CmdRunBody): Promise<void> => {
    const ack = await o.issue.handle(pairId, sinks.get(ch) ?? ch, body);
    const added = ack.state === 'saved' || (ack.state !== 'rejected' && isObj(body.inputs) && isObj(body.inputs.counterpart) && 'bizNo' in body.inputs.counterpart);
    const have = caps.get(ch);
    if (added && have?.has(CAP.copy) && o.allows('query') && !ch.closed) await sendCopy(pairId, ch, have);
  };
  return {
    async open(pairId, ch, peerCaps) {
      const have = new Set(peerCaps);
      caps.set(ch, have);
      live.set(pairId, ch);
      const sink = sinkFor(ch, have);
      sinks.set(ch, sink);
      if (have.has(CAP.issue)) o.issue.attach(pairId, sink, { address: have.has(CAP.address) });
      if (approves(ch)) o.approve!.gate.attach(pairId, sink);
      if (have.has(CAP.copy) && o.allows('query')) await sendCopy(pairId, ch, have);
      if (o.docs && have.has(CAP.docs) && o.allows('file_offer')) void o.docs.open(ch);
    },
    async handle(pairId, ch, env: Envelope) {
      if (env.type === 'px.enroll' || env.type === 'gate.response' || env.type === 'gate.refresh') {
        if (!approves(ch)) return true;
        const a = o.approve!;
        if (env.type === 'px.enroll') {
          const ack = await a.enroll(pairId, env.body as PxEnrollBody);
          if (!ch.closed) ch.send('px.ack', ack);
        } else if (env.type === 'gate.response') await a.gate.answer(pairId, env.body as GateResponseBody);
        else a.gate.refresh(pairId, env.body as GateRefreshBody);
        return true;
      }
      if (env.type === 'cmd.resume') {
        if (caps.get(ch)?.has(CAP.issue)) await o.issue.resume(pairId, ch, env.body as CmdResumeBody);
        return true;
      }
      if (env.type === 'human.response') {
        if (caps.get(ch)?.has(CAP.issue)) await o.issue.human(pairId, ch, env.body as { runId?: unknown; reqId?: unknown; value?: unknown });
        return true;
      }
      if (env.type === 'doc.want') {
        if (o.docs && caps.get(ch)?.has(CAP.docs) && o.allows('file_offer')) void o.docs.want(ch, env.body as DocWantBody);
        return true;
      }
      if (env.type !== 'cmd.run') return false;
      if (!caps.get(ch)?.has(CAP.issue)) return true;
      await runCmd(pairId, ch, env.body as CmdRunBody);
      return true;
    },
    close(pairId, ch) {
      const sink = sinks.get(ch);
      if (sink) {
        o.issue.detach(pairId, sink);
        o.approve?.gate.detach(pairId, sink);
      }
      o.docs?.close(ch);
      caps.delete(ch);
      sinks.delete(ch);
      if (live.get(pairId) === ch) live.delete(pairId);
    },
    async refreshCopy() {
      for (const [pairId, ch] of [...live]) {
        const have = caps.get(ch);
        if (ch.closed || !have?.has(CAP.copy) || !o.allows('query')) continue;
        await sendCopy(pairId, ch, have).catch(() => log('main.phone_copy', { result: 'refresh_failed' }));
      }
    },
  };
}

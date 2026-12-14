import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import ts from 'typescript';
import { SHELL_METHODS } from '../apps/desktop/src/ipc.ts';

const SHELL_DIR = new URL('../apps/desktop/static/shell/', import.meta.url);
const IPC_FILE = new URL('../apps/desktop/src/ipc.ts', import.meta.url);
const spec: Readonly<Record<string, Readonly<Record<string, { required?: boolean }>>>> = SHELL_METHODS;

function eachNode(file: URL, kind: ts.ScriptKind, visit: (node: ts.Node, at: string) => void): void {
  const name = file.pathname.split('/').at(-1) ?? '';
  const sf = ts.createSourceFile(name, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, kind);
  const walk = (node: ts.Node): void => {
    visit(node, `${name}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    ts.forEachChild(node, walk);
  };
  walk(sf);
}

const rendererFiles = fs.readdirSync(SHELL_DIR).filter((f) => f.endsWith('.js')).map((f) => new URL(f, SHELL_DIR));
const calleeName = (e: ts.Expression): string => (ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : '');
const keyName = (p: ts.ObjectLiteralElementLike): string | null => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : null);

describe('화면이 부르는 IPC는 ipc.ts의 표와 맞는다', () => {
  it('없는 메서드, 표에 없는 칸, 빠진 필수 칸이 없다', () => {
    const wrong: string[] = [];
    let seen = 0;
    for (const file of rendererFiles) {
      eachNode(file, ts.ScriptKind.JS, (node, at) => {
        if (!ts.isCallExpression(node) || !/^(call|\w+Call)$/.test(calleeName(node.expression))) return;
        const [method, params] = node.arguments;
        if (!method || !ts.isStringLiteralLike(method)) return;
        seen += 1;
        const fields = spec[method.text];
        if (!fields) return void wrong.push(`${at} ${method.text}: 표에 없는 메서드`);
        if (calleeName(node.expression) !== 'call' || (params && !ts.isObjectLiteralExpression(params))) return;
        const given = params?.properties ?? [];
        const keys = given.map(keyName);
        for (const k of keys) if (k !== null && !(k in fields)) wrong.push(`${at} ${method.text}: 표에 없는 칸 ${k}`);
        if (given.some((p) => ts.isSpreadAssignment(p))) return;
        for (const [k, f] of Object.entries(fields)) if (f.required && !keys.includes(k)) wrong.push(`${at} ${method.text}: 필수 칸 ${k} 빠짐`);
      });
    }
    assert.ok(seen > 100, `읽은 호출 ${seen}개`);
    assert.deepEqual(wrong, []);
  });

  it('main이 보내는 이벤트 종류와 화면이 받는 종류가 같다', () => {
    const sent = new Set<string>();
    eachNode(IPC_FILE, ts.ScriptKind.TS, (node) => {
      if (!ts.isTypeAliasDeclaration(node) || node.name.text !== 'ShellEvent' || !ts.isUnionTypeNode(node.type)) return;
      for (const member of node.type.types) {
        if (!ts.isTypeLiteralNode(member)) continue;
        for (const m of member.members) if (ts.isPropertySignature(m) && keyName(m as never) === 'type' && m.type && ts.isLiteralTypeNode(m.type) && ts.isStringLiteral(m.type.literal)) sent.add(m.type.literal.text);
      }
    });
    const handled = new Set<string>();
    for (const file of rendererFiles) {
      eachNode(file, ts.ScriptKind.JS, (node) => {
        if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return;
        if (node.left.getText() === 'ev.type' && ts.isStringLiteralLike(node.right)) handled.add(node.right.text);
      });
    }
    assert.ok(sent.size > 10, `읽은 이벤트 ${sent.size}종`);
    assert.deepEqual([...handled].sort(), [...sent].sort());
  });
});

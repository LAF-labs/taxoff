const WRAPPERS = new Set(['TSAsExpression', 'TSNonNullExpression', 'TSTypeAssertion', 'TSSatisfiesExpression']);

function unwrap(node) {
  while (node && WRAPPERS.has(node.type)) node = node.expression;
  return node;
}

function isConstant(node) {
  node = unwrap(node);
  if (!node) return false;
  switch (node.type) {
    case 'Literal':
      return true;
    case 'TemplateLiteral':
      return node.expressions.length === 0;
    case 'UnaryExpression':
      return isConstant(node.argument);
    case 'ArrayExpression':
      return node.elements.every((e) => e !== null && isConstant(e));
    case 'ObjectExpression':
      return node.properties.every((p) => p.type === 'Property' && !p.computed && p.kind === 'init' && !p.method && isConstant(p.value));
    default:
      return false;
  }
}

function returned(fn) {
  if (fn.body.type !== 'BlockStatement') return fn.body;
  const [only, ...rest] = fn.body.body;
  return !rest.length && only?.type === 'ReturnStatement' ? only.argument : null;
}

export default {
  meta: {
    type: 'problem',
    docs: { description: '제품 조립 코드의 포트는 고정값만 돌려주지 않는다' },
    messages: {
      constant: '제품 조립 코드의 {{name}}이(가) 입력과 상관없이 고정값을 돌려준다. 실제 설치본에서는 늘 같은 답이라 조용히 실패한다. 실제 구현을 잇거나, 쓰지 않는 길이면 부르는 쪽까지 지운다.',
    },
    schema: [],
  },
  create(context) {
    const check = (fn) => {
      const p = fn.parent;
      if (p?.type !== 'Property' || p.value !== fn) return;
      const value = returned(fn);
      if (value && isConstant(value)) context.report({ node: p, messageId: 'constant', data: { name: context.sourceCode.getText(p.key) } });
    };
    return { ArrowFunctionExpression: check, FunctionExpression: check };
  },
};

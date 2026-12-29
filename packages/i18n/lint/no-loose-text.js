const TEXT_NAMES =
  /^(aria-label|aria-description|aria-placeholder|aria-roledescription|aria-valuetext|placeholder|title|alt|label|description|heading|hint|helperText|emptyText|emptyTitle|emptyDescription|confirmLabel|cancelLabel|submitLabel|actionLabel)$/;
const LETTERS = /\p{L}{2,}/u;
const SAME_EVERYWHERE = new Set([
  'Physalis',
  'Brain',
  'GitHub',
  'Google',
  'Markdown',
  'Obsidian',
  'Anthropic',
  'OpenAI',
  'Ollama',
  'Claude',
  'Claude Code',
  'Codex',
  'Gemini',
  'Gemini CLI',
  'OpenBot',
]);

const noLooseText = {
  meta: {
    type: 'problem',
    docs: { description: 'Texts of a migrated file come from @physalis/i18n.' },
    schema: [],
    messages: { text: 'Loose text "{{text}}": use a message of @physalis/i18n (m.area.key).' },
  },
  create(context) {
    const migrated = context.sourceCode.ast.body.some(
      (node) => node.type === 'ImportDeclaration' && node.source.value === '@physalis/i18n',
    );
    if (!migrated) return {};

    function check(node, value) {
      const text = value.trim();
      if (LETTERS.test(text) && !SAME_EVERYWHERE.has(text)) {
        context.report({ node, messageId: 'text', data: { text: text.slice(0, 40) } });
      }
    }

    function shown(node) {
      switch (node.type) {
        case 'Literal':
          if (typeof node.value === 'string') check(node, node.value);
          break;
        case 'TemplateLiteral':
          for (const quasi of node.quasis) check(quasi, quasi.value.cooked ?? '');
          for (const expression of node.expressions) shown(expression);
          break;
        case 'ConditionalExpression':
          shown(node.consequent);
          shown(node.alternate);
          break;
        case 'LogicalExpression':
          if (node.operator !== '&&') shown(node.left);
          shown(node.right);
          break;
        case 'BinaryExpression':
          if (node.operator === '+') {
            shown(node.left);
            shown(node.right);
          }
          break;
      }
    }

    return {
      JSXText(node) {
        check(node, node.value);
      },
      JSXExpressionContainer(node) {
        if (node.parent.type !== 'JSXAttribute') shown(node.expression);
      },
      JSXAttribute(node) {
        if (!TEXT_NAMES.test(String(node.name.name)) || node.value === null) return;
        shown(node.value.type === 'JSXExpressionContainer' ? node.value.expression : node.value);
      },
      Property(node) {
        if (node.computed || node.parent.type !== 'ObjectExpression') return;
        const name = node.key.type === 'Identifier' ? node.key.name : String(node.key.value);
        if (TEXT_NAMES.test(name)) shown(node.value);
      },
      CallExpression(node) {
        const { callee } = node;
        const target = callee.type === 'MemberExpression' ? callee.object : callee;
        if (target.type === 'Identifier' && target.name === 'toast' && node.arguments[0]) shown(node.arguments[0]);
      },
    };
  },
};

export default noLooseText;

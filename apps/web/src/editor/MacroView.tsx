import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { useState } from 'react';
import { PLAIN_BODY_MACROS } from './extensions';

export function MacroView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const [editing, setEditing] = useState(false);
  const name: string = node.attrs.name;
  let params: Record<string, string> = {};
  try {
    params = JSON.parse(node.attrs.params || '{}');
  } catch {
    params = {};
  }
  const plain = PLAIN_BODY_MACROS.has(name) || node.attrs.bodyText != null;
  const summary = Object.entries(params)
    .filter(([k]) => k !== 'originalMacro')
    .map(([k, v]) => `${k || '기본'}=${v}`)
    .join(', ');
  return (
    <NodeViewWrapper className={`macro-node macro-${name}${selected ? ' selected' : ''}`} data-macro={name}>
      <div className="macro-head" contentEditable={false}>
        <span className="macro-name">⚙ {name}</span>
        <span className="macro-params">{summary}</span>
        <button type="button" className="link small" onClick={() => setEditing(!editing)}>설정</button>
        <button type="button" className="link small danger" onClick={() => deleteNode()}>삭제</button>
      </div>
      {editing && (
        <div className="macro-form" contentEditable={false}>
          <textarea
            defaultValue={JSON.stringify(params, null, 2)}
            rows={4}
            onBlur={(e) => {
              try {
                const v = JSON.parse(e.target.value);
                updateAttributes({ params: JSON.stringify(v) });
              } catch {
                alert('JSON 형식이 올바르지 않습니다.');
              }
            }}
          />
          <div className="muted small">파라미터(JSON). 예: {'{"title":"참고","language":"java"}'}</div>
        </div>
      )}
      {plain ? (
        <textarea
          className="macro-plain"
          contentEditable={false}
          value={node.attrs.bodyText ?? ''}
          rows={Math.min(20, Math.max(3, String(node.attrs.bodyText ?? '').split('\n').length + 1))}
          onChange={(e) => updateAttributes({ bodyText: e.target.value })}
          spellCheck={false}
        />
      ) : (
        <NodeViewContent className="macro-body" />
      )}
    </NodeViewWrapper>
  );
}

export function InlineMacroView({ node, updateAttributes, selected }: NodeViewProps) {
  let params: Record<string, string> = {};
  try {
    params = JSON.parse(node.attrs.params || '{}');
  } catch {
    params = {};
  }
  const label = params.title || params.key || params.name || params[''] || node.attrs.name;
  return (
    <NodeViewWrapper as="span" className={`inline-macro${selected ? ' selected' : ''}`} contentEditable={false}>
      <button
        type="button"
        className="inline-macro-chip"
        title={`${node.attrs.name} 매크로 (클릭하여 파라미터 편집)`}
        onClick={() => {
          const v = prompt(`${node.attrs.name} 파라미터 (JSON)`, JSON.stringify(params));
          if (v == null) return;
          try {
            updateAttributes({ params: JSON.stringify(JSON.parse(v)) });
          } catch {
            alert('JSON 형식이 올바르지 않습니다.');
          }
        }}
      >
        {node.attrs.name}: {label}
      </button>
    </NodeViewWrapper>
  );
}

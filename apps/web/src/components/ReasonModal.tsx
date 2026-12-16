import { useState } from 'react';
import { cleanText } from '@reimsys/shared';
import { Modal } from '../ui';

/** A few words that are required: why a receipt should be accepted, or why not. */
export function ReasonModal({ title, intro, label, button, max, initial = '', busy, onClose, onSubmit }: { title: string; intro: string; label: string; button: string; max: number; initial?: string; busy?: boolean; onClose: () => void; onSubmit: (text: string) => void }) {
  const [text, setText] = useState(initial);
  return (
    <Modal title={title} onClose={onClose}>
      <p>{intro}</p>
      <label className="f"><span>{label}</span><textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Required" maxLength={max} autoFocus /></label>
      <div className="btns"><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn pri" disabled={cleanText(text).length < 4 || busy} onClick={() => onSubmit(cleanText(text))}>{button}</button></div>
    </Modal>
  );
}

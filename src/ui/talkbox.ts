// The box to talk to Iris, in her window and in the chatbot. Both are this one
// code: while each had its own, what was put in one was missing in the other
// (the stop button 12-23; pictures 12-28, the person: "지금 그 챗봇모양의 iris를
// 누르면 사진첨부가 안돼. 새 창에서는 되는데"). Enter sends the words with the
// pictures put on this box: pasted, dropped anywhere on its window, or picked
// with ＋, and shown small with ✕. Each box keeps its own pictures, so words
// sent from one never take along what waits on the other.
import { PICTURE_TYPES, type Picture, readPictures, thumbsEl } from './chatview';
import { el } from './dom';
import { toast } from './toasts';

interface Parts {
  win: HTMLElement;
  input: HTMLInputElement | HTMLTextAreaElement;
  plus: HTMLElement;
  // Where its pictures show, and the conversation over the box.
  thumbs: HTMLElement;
  msgs: HTMLElement;
}

// `say` sends the words, and takes the pictures off the box as the message
// goes: one that does not go (no folder picked, an unknown command) leaves
// them there. Gives back what a send button presses.
export function talkBox({ win, input, plus, thumbs, msgs }: Parts, busy: () => boolean, say: (text: string, take: () => Picture[]) => void): () => void {
  const pics: Picture[] = [];

  const draw = (): void => {
    // The box grows into the conversation, whose end stays in view.
    const atEnd = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 40;
    const remove = (i: number): void => {
      pics.splice(i, 1);
      draw();
      input.focus();
    };
    thumbs.replaceChildren(...(pics.length ? [thumbsEl(pics, remove)] : []));
    if (atEnd) msgs.scrollTop = msgs.scrollHeight;
  };

  // The caret goes to the box with a picture put on or taken off: left on the
  // page, the next digit typed would press a button of a card (app.ts).
  const put = (files: Iterable<File>): void => {
    readPictures(files, pics.length, (why) => toast('Iris', why, 'red'), (p) => {
      pics.push(p);
      draw();
    });
    input.focus();
  };

  const send = (): void => {
    const text = input.value.trim();
    // While she answers, the words and the pictures wait on the box.
    if (busy() || (!text && !pics.length)) return;
    input.value = '';
    say(text, () => {
      const gone = pics.splice(0);
      draw();
      return gone;
    });
    // What was said is in view, also from further up the conversation.
    msgs.scrollTop = msgs.scrollHeight;
  };

  const box: HTMLElement = input;
  box.addEventListener('keydown', (e) => {
    // A key the command menu took is not the box's (irismain.ts).
    if (e.key !== 'Enter' || e.isComposing || e.defaultPrevented) return;
    // Shift+Enter is a new line, in a box of several lines.
    if (e.shiftKey && input instanceof HTMLTextAreaElement) return;
    e.preventDefault();
    send();
  });
  box.addEventListener('paste', (e) => {
    const files = e.clipboardData?.files;
    if (!files?.length) return;
    e.preventDefault();
    put(files);
  });
  win.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  });
  win.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    put(e.dataTransfer.files);
  });
  const file = el('input');
  file.type = 'file';
  file.accept = PICTURE_TYPES;
  file.multiple = true;
  file.hidden = true;
  file.onchange = () => {
    if (file.files) put([...file.files]);
    file.value = '';
  };
  plus.after(file);
  plus.onclick = () => file.click();

  return send;
}

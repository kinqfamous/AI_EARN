/** Shared dialog behavior; caller owns mounting and cancellation safety. */
export function bindDialogFocus(node:HTMLElement,doc:Document,isBusy:()=>boolean,onClose:()=>void):()=>void {
  const previous=doc.activeElement as HTMLElement|null;
  const controls=()=>Array.from(node.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')).filter(el=>!el.hidden);
  (controls()[0]||node).focus();
  const key=(event:KeyboardEvent)=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(!isBusy())onClose();}
    if(event.key==='Tab'){
      const items=controls(),first=items[0],last=items[items.length-1];
      if(!first){event.preventDefault();node.focus();}
      else if(event.shiftKey&&(doc.activeElement===first||doc.activeElement===node)){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&(doc.activeElement===last||doc.activeElement===node)){event.preventDefault();first.focus();}
    }
  };
  const contain=(event:FocusEvent)=>{if(event.target&&!node.contains(event.target as Node))(controls()[0]||node).focus();};
  doc.addEventListener('keydown',key);doc.addEventListener('focusin',contain);
  return()=>{doc.removeEventListener('keydown',key);doc.removeEventListener('focusin',contain);if(previous?.isConnected)previous.focus();};
}

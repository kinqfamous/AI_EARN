'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import { bindDialogFocus } from '@/lib/security/dialog-focus';

export function AccessibleDialog({ titleId, descriptionId, busy, onClose, className='', children }: {
  titleId:string; descriptionId?:string; busy:boolean; onClose:()=>void; className?:string; children:ReactNode;
}) {
  const root=useRef<HTMLElement>(null), close=useRef(onClose), submitting=useRef(busy);
  close.current=onClose;submitting.current=busy;
  useEffect(()=>{
    const node=root.current;if(!node)return;
    return bindDialogFocus(node,document,()=>submitting.current,()=>close.current());
  },[]);
  return <div className="overlay" onMouseDown={event=>{if(event.target===event.currentTarget&&!busy)onClose();}}><section ref={root} tabIndex={-1} className={`dialog ${className}`} role="dialog" aria-modal="true" aria-busy={busy} aria-labelledby={titleId} aria-describedby={descriptionId}>{children}</section></div>;
}

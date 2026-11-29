'use client';

import { useState, type FormEvent } from 'react';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import EditorImage from '@tiptap/extension-image';
import { Markdown } from '@tiptap/markdown';
import { articleDocumentFacts, mediaPath, safeArticleHref, sanitizeEditorDocument, type EditorNode } from '@/lib/blog/schema';
import { PrivateBlogImage } from './PrivateBlogImage';
import { uploadBlogImage } from './blog-admin-client';

function ImageNode({node,updateAttributes}:NodeViewProps) {
  const id = typeof node.attrs.src === 'string' ? mediaPath.exec(node.attrs.src)?.[1] : null;
  return <NodeViewWrapper contentEditable={false} className="blog-editor-image">
    {id && <PrivateBlogImage id={id} alt={node.attrs.alt || ''}/>}
    <label>Alternative text<input value={node.attrs.alt || ''} maxLength={220} onChange={event => updateAttributes({alt:event.target.value})}/></label>
  </NodeViewWrapper>;
}

const ArticleImage = EditorImage.extend({
  addNodeView() { return ReactNodeViewRenderer(ImageNode); },
  parseHTML() {
    return [{tag:'img[src]',getAttrs:node => typeof node!=='string' && mediaPath.test(node.getAttribute('src') ?? '') ? {} : false}];
  },
});

const extensions = [
  StarterKit.configure({
    heading:{ levels:[2,3,4,5,6] },
    link:{openOnClick:false,autolink:false,linkOnPaste:false,isAllowedUri: url => !!safeArticleHref(url)},
  }),
  TableKit.configure({table:{resizable:false}}), ArticleImage, Markdown,
];

type Tool = { label:string; run:() => void; active?:boolean; disabled?:boolean };
export function BlogEditor({content,onChange}:{content:EditorNode;onChange:(value:EditorNode)=>void}) {
  const [insertion, setInsertion] = useState<'link'|'image'|'markdown'|null>(null);
  const [input, setInput] = useState('');
  const [file, setFile] = useState<File|null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const editor = useEditor({
    extensions, content, immediatelyRender:false, shouldRerenderOnTransaction:true,
    editorProps:{attributes:{class:'blog-prose blog-editable','aria-label':'Article content',role:'textbox','aria-multiline':'true'}},
    onUpdate:({editor: instance}) => onChange(instance.getJSON() as EditorNode),
  });
  if (!editor) return <p role="status">Loading article editor…</p>;
  const facts = articleDocumentFacts(content);
  const open = (kind:'link'|'image'|'markdown', value='') => {setInsertion(kind);setInput(value);setFile(null);setError('');};
  const tools: Tool[] = [
    {label:'Paragraph',run:()=>editor.chain().focus().setParagraph().run(),active:editor.isActive('paragraph')},
    ...([2,3,4,5,6] as const).map(level => ({label:'H'+level,run:()=>editor.chain().focus().toggleHeading({level}).run(),active:editor.isActive('heading',{level})})),
    {label:'Bold',run:()=>editor.chain().focus().toggleBold().run(),active:editor.isActive('bold')},
    {label:'Italic',run:()=>editor.chain().focus().toggleItalic().run(),active:editor.isActive('italic')},
    {label:'Underline',run:()=>editor.chain().focus().toggleUnderline().run(),active:editor.isActive('underline')},
    {label:'Bulleted list',run:()=>editor.chain().focus().toggleBulletList().run(),active:editor.isActive('bulletList')},
    {label:'Numbered list',run:()=>editor.chain().focus().toggleOrderedList().run(),active:editor.isActive('orderedList')},
    {label:'Quote',run:()=>editor.chain().focus().toggleBlockquote().run(),active:editor.isActive('blockquote')},
    {label:'Code block',run:()=>editor.chain().focus().toggleCodeBlock().run(),active:editor.isActive('codeBlock')},
    {label:'Link',run:()=>open('link',editor.getAttributes('link').href || ''),active:editor.isActive('link')},
    {label:'Image',run:()=>open('image')},
    {label:'Table',run:()=>editor.chain().focus().insertTable({rows:3,cols:3,withHeaderRow:true}).run()},
    {label:'Add table row',run:()=>editor.chain().focus().addRowAfter().run(),disabled:!editor.isActive('table')},
    {label:'Add table column',run:()=>editor.chain().focus().addColumnAfter().run(),disabled:!editor.isActive('table')},
    {label:'Remove table',run:()=>editor.chain().focus().deleteTable().run(),disabled:!editor.isActive('table')},
    {label:'Paste Markdown',run:()=>open('markdown')},
    {label:'Undo',run:()=>editor.chain().focus().undo().run(),disabled:!editor.can().undo()},
    {label:'Redo',run:()=>editor.chain().focus().redo().run(),disabled:!editor.can().redo()},
  ];
  async function insert(event:FormEvent) {
    event.preventDefault();
    if (!editor) return;
    setError('');
    setBusy(true);
    try {
      if (insertion==='link') {
        const href=safeArticleHref(input.trim());
        if (input.trim() && !href) throw new Error('Use an HTTPS link or a path on AI EARN.');
        const command=editor.chain().focus().extendMarkRange('link');
        if (!href) command.unsetLink().run();
        else if (editor.state.selection.empty && !editor.isActive('link')) command.insertContent({type:'text',text:href,marks:[{type:'link',attrs:{href}}]}).run();
        else command.setLink({href}).run();
      } else if (insertion==='image') {
        if (!file || !input.trim()) throw new Error('Choose a picture and add alternative text.');
        const image=await uploadBlogImage(file);
        editor.chain().focus().setImage({src:image.url,alt:input.trim()}).run();
      } else if (insertion==='markdown') {
        if (!editor.markdown) throw new Error('Markdown could not be read.');
        if (input.length > 100000) throw new Error('Paste up to 100,000 characters at a time.');
        const document=sanitizeEditorDocument(editor.markdown.parse(input));
        editor.chain().focus().insertContent(document.content || []).run();
      }
      setInsertion(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The content could not be inserted.'); }
    finally { setBusy(false); }
  }
  return <>
    <div className="blog-editor">
      <div className="blog-editor-tools" role="group" aria-label="Article formatting">
        {tools.map(tool => <button type="button" className="btn" key={tool.label} aria-pressed={tool.active}
          disabled={tool.disabled || busy} onMouseDown={event=>event.preventDefault()} onClick={tool.run}>{tool.label}</button>)}
      </div>
      {insertion && <form className="blog-editor-insert" onSubmit={event => void insert(event)}>
        {insertion==='image' && <label>Choose an image<input type="file" accept="image/jpeg,image/png,image/webp" onChange={event=>setFile(event.target.files?.[0] ?? null)}/></label>}
        <label>{insertion==='image' ? 'Alternative text' : insertion==='link' ? 'Link URL' : 'Markdown text'}
          {insertion==='markdown' ? <textarea value={input} onChange={event=>setInput(event.target.value)} rows={7}/>
            : <input value={input} onChange={event=>setInput(event.target.value)} maxLength={insertion==='link'?2048:220}/>}</label>
        <div className="blog-admin-actions"><button className="btn btn-primary" disabled={busy}>{busy?'Working…':'Insert'}</button>
          <button type="button" className="btn" disabled={busy} onClick={()=>setInsertion(null)}>Cancel</button></div>
        {error && <p role="alert">{error}</p>}
      </form>}
      <EditorContent editor={editor}/>
    </div>
    <p className="help">{facts.wordCount} words · {facts.readingTime} min read</p>
  </>;
}

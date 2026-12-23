package com.powlshaw.app.nativeio;

/** Small P0-B controller. Book bytes are never interpolated into this document. */
final class ReaderController {
    static String html(ReaderSession session) {
        String template = """
            <!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
            <style>html,body,iframe{border:0;margin:0;width:100%%;height:100%%;display:block}</style>
            <iframe sandbox="allow-same-origin" title="Reader"></iframe>
            <script nonce="%s">
            const nonce='%s', isolated=%s, shell='https://localhost';
            const [, , sessionId, gen] = location.pathname.split('/');
            const generation=Number(gen), frame=document.querySelector('iframe');
            let port, seq=0, ackSeq=0, appearanceRevision=0;
            function emit(type, extra={}) {
              const message={protocol:1,sessionId,generation,seq:++seq,appearanceRevision,
                payload:{type,...extra}};
              if (ackSeq>=0) message.ackSeq=ackSeq;
              port.postMessage(JSON.stringify(message));
            }
            function receive(event) {
              const m=JSON.parse(event.data);
              if(m.protocol!==1 || m.sessionId!==sessionId || m.generation!==generation ||
                 !Number.isSafeInteger(m.seq) || m.seq<=ackSeq) return;
              const p=m.payload;
              if (p.type==='layout' && (!Number.isSafeInteger(m.appearanceRevision) ||
                  m.appearanceRevision<appearanceRevision)) return;
              ackSeq=m.seq;
              switch(p.type) {
                case 'open':
                case 'navigate': {
                  const path=p.position?.spineItemId || 'index.html';
                  if (!/^[a-zA-Z0-9_/-][a-zA-Z0-9_./-]*[.](x?html|htm)$/.test(path) ||
                      path.startsWith('/') || path.includes('..')) return emit('error',{code:'path'});
                  frame.onload=()=>{
                    const body=frame.contentDocument?.body;
                    if(!body || body.hasAttribute('data-reader-error')) return emit('error',{code:'resource'});
                    body.addEventListener('click',e=>{if(e.target.closest('a'))e.preventDefault()});
                    emit('opened');
                  };
                  frame.src='./'+path;
                  break;
                }
                case 'turn':
                  frame.contentWindow.scrollBy(0,frame.clientHeight*(p.direction==='next'?1:-1));
                  break;
                case 'layout':
                  appearanceRevision=m.appearanceRevision;
                  const style=frame.contentDocument.body.style;
                  style.fontSize=p.fontSize+'px';
                  style.lineHeight=String(p.lineHeight);
                  style.columnCount=String(p.columns);
                  requestAnimationFrame(()=>emit('layoutApplied'));
                  break;
                case 'suspend': frame.style.display='none'; break;
                case 'resume': frame.style.display='block'; break;
                case 'destroy': frame.remove(); port.close(); break;
                default: emit('error',{code:'unsupported'});
              }
            }
            function bind(event) {
              if (port || event.data!==nonce || event.ports.length!==1) return;
              if (isolated ? event.source!==null : event.source!==parent || event.origin!==shell) return;
              removeEventListener('message',bind);
              port=event.ports[0];
              port.onmessage=receive;
              emit('ready');
            }
            addEventListener('message',bind);
            if(!isolated) parent.postMessage(nonce,shell);
            </script>
            """;
        return String.format(java.util.Locale.ROOT, template, session.nonce, session.nonce, session.isolated);
    }
}

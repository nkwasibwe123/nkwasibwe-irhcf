"use strict";

/* Browser & Download workspace: browser-native navigation and downloads.
 * It deliberately does not proxy arbitrary URLs through the IRHCF server.
 * Bookmarks/history are local to this browser profile; native download progress
 * and cancellation are owned by the browser/Android download provider.
 */
(function(){
  const root=document.getElementById("irhcfBrowserWorkspace");
  if(!root||root.dataset.ready==="true")return;
  root.dataset.ready="true";
  const $=id=>root.querySelector("#"+id);
  const status=$("irhcfBrowserStatus");
  const historyKey="irhcf_friends_browser_history_v1";
  const bookmarksKey="irhcf_friends_browser_bookmarks_v1";
  let history=[],bookmarks=[];
  const safeUrl=value=>{
    try{
      const url=new URL(String(value||"").trim());
      if(!["http:","https:"].includes(url.protocol))return null;
      if(url.username||url.password)return null;
      return url;
    }catch(_){return null;}
  };
  const read=(key)=>{try{const value=JSON.parse(localStorage.getItem(key)||"[]");return Array.isArray(value)?value:[];}catch(_){return[];}};
  const write=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value));return true;}catch(_){status.textContent="Browser storage is unavailable or full.";return false;}};
  const say=value=>{status.textContent=value;};
  function render(){
    const h=$("irhcfBrowserHistory"),b=$("irhcfBrowserBookmarks");
    h.replaceChildren();b.replaceChildren();
    history.slice(0,30).forEach(item=>h.append(makeLink(item,"history")));
    bookmarks.forEach(item=>b.append(makeLink(item,"bookmark")));
    $("irhcfHistoryEmpty").hidden=history.length>0;
    $("irhcfBookmarksEmpty").hidden=bookmarks.length>0;
  }
  function makeLink(item,kind){
    const row=document.createElement("div");row.className="irhcf-browser-row";
    const open=document.createElement("button");open.type="button";open.className="irhcf-browser-link";open.textContent=item.title||item.url;
    open.addEventListener("click",()=>navigate(item.url));
    const remove=document.createElement("button");remove.type="button";remove.className="irhcf-browser-remove";remove.textContent="Remove";
    remove.addEventListener("click",()=>{if(kind==="history")history=history.filter(x=>x.url!==item.url);else bookmarks=bookmarks.filter(x=>x.url!==item.url);write(kind==="history"?historyKey:bookmarksKey,kind==="history"?history:bookmarks);render();});
    row.append(open,remove);return row;
  }
  function navigate(raw){
    const url=safeUrl(raw);
    if(!url){say("Enter a valid HTTP or HTTPS website address.");return;}
    const item={url:url.href,title:url.hostname,visitedAt:new Date().toISOString()};
    history=[item,...history.filter(x=>x.url!==item.url)].slice(0,100);
    write(historyKey,history);render();
    const link=document.createElement("a");
    link.href=url.href;link.target="_blank";link.rel="noopener noreferrer";
    document.body.append(link);link.click();link.remove();
    say("Sent "+url.hostname+" to your browser to open in a new tab. If the browser blocks it, allow popups or open the address manually.");
  }
  $("irhcfBrowserGo").addEventListener("click",()=>navigate($("irhcfBrowserAddress").value));
  $("irhcfBrowserAddress").addEventListener("keydown",event=>{if(event.key==="Enter")navigate(event.currentTarget.value);});
  $("irhcfBrowserBookmark").addEventListener("click",()=>{
    const url=safeUrl($("irhcfBrowserAddress").value);if(!url){say("Open a valid HTTP or HTTPS address first.");return;}
    bookmarks=[{url:url.href,title:url.hostname},...bookmarks.filter(x=>x.url!==url.href)].slice(0,100);
    write(bookmarksKey,bookmarks);render();say("Bookmark saved on this browser.");
  });
  $("irhcfBrowserClearHistory").addEventListener("click",()=>{history=[];write(historyKey,history);render();say("Local browsing history cleared.");});
  $("irhcfDownloadStart").addEventListener("click",()=>{
    const url=safeUrl($("irhcfDownloadAddress").value);
    if(!url){say("Enter a valid HTTP or HTTPS download URL.");return;}
    const anchor=document.createElement("a");anchor.href=url.href;anchor.rel="noopener noreferrer";anchor.target="_blank";
    const filename=$("irhcfDownloadName").value.trim();if(filename)anchor.download=filename.replace(/[\\/\\0-\\x1f]/g,"_").slice(0,160);
    document.body.append(anchor);anchor.click();anchor.remove();
    say("Download request handed to your browser. Actual progress, pause, resume and cancellation are managed by Android/browser; this page cannot verify the remote file or report native progress.");
  });
  $("irhcfLocalFiles").addEventListener("change",event=>{
    const list=$("irhcfLocalFileList");list.replaceChildren();
    [...(event.target.files||[])].slice(0,40).forEach(file=>{
      const row=document.createElement("div");row.className="irhcf-browser-file";
      const label=document.createElement("span");label.textContent=file.name+" · "+(file.size<1024?file.size+" B":(file.size/1024/1024).toFixed(2)+" MB");
      const preview=document.createElement("button");preview.type="button";preview.textContent="Preview";
      preview.disabled=!(file.type.startsWith("image/")||file.type.startsWith("audio/")||file.type.startsWith("video/")||file.type==="application/pdf");
      preview.addEventListener("click",()=>{const objectUrl=URL.createObjectURL(file);const link=document.createElement("a");link.href=objectUrl;link.target="_blank";link.rel="noopener noreferrer";document.body.append(link);link.click();link.remove();say("Sent the local file to your browser for preview. The file remains on this device.");setTimeout(()=>URL.revokeObjectURL(objectUrl),300000);});
      row.append(label,preview);list.append(row);
    });
    say((event.target.files?.length||0)+" local file(s) selected. Files remain on this device; selection is not uploaded or synced.");
  });
  history=read(historyKey);bookmarks=read(bookmarksKey);render();
})();
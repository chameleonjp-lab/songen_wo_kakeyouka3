import { language, t } from "./i18n.js";
const words={
 ja:["相手","結果画像を保存","Xの投稿画面を開く","保存した画像を投稿画面で添付してください。","画像を準備できませんでした。本文だけ共有できます。","画像と投稿"],
 en:["Opponent","Save result image","Open X composer","Save the image and attach it to your post.","Couldn't prepare the image. Text sharing is available.","Image and post"],
 es:["Rival","Guardar imagen","Abrir publicación en X","Guarda la imagen y adjúntala a tu publicación.","No se pudo preparar la imagen. Puedes compartir el texto.","Imagen y publicación"],
 "pt-BR":["Adversário","Salvar imagem","Abrir publicação no X","Salve a imagem e anexe à publicação.","Não foi possível preparar a imagem. O texto pode ser compartilhado.","Imagem e publicação"],
 "zh-Hans":["对手","保存结果图片","打开 X 发帖页面","请保存图片并添加到帖子。","未能生成图片，仍可分享文字。","图片和发帖"],
 "zh-Hant":["對手","儲存結果圖片","開啟 X 發文頁面","請儲存圖片並附加到貼文。","無法產生圖片，仍可分享文字。","圖片與發文"],
 fr:["Adversaire","Enregistrer l’image","Ouvrir la rédaction sur X","Enregistrez l’image, puis ajoutez-la à votre publication.","Image indisponible. Le texte reste partageable.","Image et publication"],
 de:["Gegner","Ergebnisbild speichern","X-Editor öffnen","Speichere das Bild und hänge es an deinen Beitrag an.","Bild nicht verfügbar. Text kann geteilt werden.","Bild und Beitrag"],
 ko:["상대","결과 이미지 저장","X 게시 화면 열기","이미지를 저장하고 게시물에 첨부하세요.","이미지를 만들 수 없습니다. 텍스트는 공유할 수 있습니다.","이미지 및 게시"],
 ru:["Соперник","Сохранить изображение","Открыть редактор X","Сохраните изображение и прикрепите его к записи.","Изображение недоступно. Текст можно отправить.","Изображение и запись"],
 it:["Avversario","Salva immagine","Apri compositore X","Salva l’immagine e allegala al post.","Immagine non disponibile. Il testo si può condividere.","Immagine e post"],
 id:["Lawan","Simpan gambar hasil","Buka editor X","Simpan gambar dan lampirkan ke kiriman.","Gambar tidak tersedia. Teks dapat dibagikan.","Gambar dan kiriman"],
 tr:["Rakip","Sonuç görselini kaydet","X düzenleyicisini aç","Görseli kaydedip gönderine ekle.","Görsel hazırlanamadı. Metni paylaşabilirsin.","Görsel ve gönderi"],
 vi:["Đối thủ","Lưu ảnh kết quả","Mở trình soạn X","Lưu ảnh rồi đính kèm vào bài đăng.","Không tạo được ảnh. Bạn vẫn có thể chia sẻ văn bản.","Ảnh và bài đăng"],
 th:["คู่แข่ง","บันทึกภาพผลลัพธ์","เปิดหน้าโพสต์ X","บันทึกภาพแล้วแนบในโพสต์","สร้างภาพไม่ได้ แต่ยังแชร์ข้อความได้","ภาพและโพสต์"],
};
export function opponentLabel(){return (words[language]??words.en)[0];}

export function paintResultImage(data){
 const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d");
 if(!ctx)throw new Error("Canvas unavailable");
 const W=920, left=92, right=828, center=W/2, content=right-left;
 const ink="#f8f4ec", muted="#c8c2b6", gold="#f7d66b", cream="#fff4d0";
 const layers=[], panels=[], separators=[];
 const font=(n,w)=>`${w} ${n}px system-ui,-apple-system,"Noto Sans CJK JP",sans-serif`;
 const graphemes=typeof Intl.Segmenter==="function"?new Intl.Segmenter(language,{granularity:"grapheme"}):null;
 const split=value=>graphemes?Array.from(graphemes.segment(value),entry=>entry.segment):Array.from(value);
 let y=78;
 const measure=(s,n,w)=>{ctx.font=font(n,w);return ctx.measureText(s).width;};
 const paint=(value,x,size,color,weight,max,align="left")=>{
  if(!value)return;
  const width=s=>measure(s,size,weight);
  let line="";
  const add=()=>{
   const w=width(line);
   layers.push({text:line,x:x-(align==="center"?w/2:align==="right"?w:0),y,size,color,weight});
   y+=Math.ceil(size*1.36);line="";
  };
  for(const u of split(value)){
   if(u==="\n"){if(line)add();continue;}
   if(line&&width(line+u)>max){
    const at=line.lastIndexOf(" ");
    if(at>line.length*.45&&line.length-at>1){
     const rest=line.slice(at+1);
     line=line.slice(0,at);
     add();
     line=rest;
    }else{add();if(u===" ")continue;}
   }
   line+=u;
  }
  if(line)add();
 };
 const heading=(value,size,color,weight)=>paint(value,center,size,color,weight,content,"center");
 const single=(value,x,size,color,weight,width,align,min=18)=>{
  while(size>min&&measure(value,size,weight)>width)size--;
  paint(value,x,size,color,weight,width,align);
 };

 heading(data.title,34,ink,750);
 y+=12;
 single(data.outcome,center,63,cream,900,content,"center",48);
 if(data.reason)single(data.reason,center,29,muted,500,content,"center",24);
 y+=12;
 const ownScore=data.players[0]?.score;
 if(ownScore&&ownScore!=="—")single(ownScore,center,110,gold,900,content,"center");
 else if(ownScore)heading(ownScore,48,muted,650);
 y+=24;

 // Match the result panel's two columns. Wrap long identities independently,
 // preserving every grapheme and giving the two cards one common height.
 const top=y,gap=20,boxW=(content-gap)/2,inset=24;
 let end=top;
 const havePhoto=data.players.some(p=>Boolean(p.appearance));
 const photoTop=top+16, photoSize=64, photoHeight=photoSize*3;

 for(const [i,p] of data.players.entries()){
  const x=left+i*(boxW+gap);
  y=havePhoto ? photoTop+photoHeight+16 : top+16;
  paint(p.role,x+inset,25,gold,720,boxW-2*inset);
  paint(p.identity,x+inset,30,ink,750,boxW-2*inset);
  end=Math.max(end,y);
  panels.push(x);
 }
 const scoreTop=end;
 for(const [i,p] of data.players.entries()){
  y=scoreTop;
  single(p.score,panels[i]+inset,41,p.score==="—"?muted:ink,800,boxW-2*inset,"left");
  end=Math.max(end,y+12);
 }
 y=end+28;

 if(data.breakdown.length){
  heading(data.breakdownLabel,30,ink,750);
  y+=5;
  for(const [label,value] of data.breakdown){
   const row=y;
   paint(label,left+8,26,muted,500,content-308);
   const labelEnd=y;y=row;
   single(value,right-8,26,ink,680,278,"right");
   y=Math.max(labelEnd,y)+10;
   separators.push(y-3);
   y+=8;
  }
  separators.pop();
 }
 canvas.width=W;canvas.height=y+56;
 const H=canvas.height;
 const bg=ctx.createLinearGradient(0,0,0,H);
 bg.addColorStop(0,"#171a23");bg.addColorStop(.62,"#101218");bg.addColorStop(1,"#0a0b10");
 ctx.fillStyle=bg;ctx.fillRect(0,0,W,H);
 const glow=(x,yy,r,color)=>{
  const g=ctx.createRadialGradient(x,yy,0,x,yy,r);
  g.addColorStop(0,color);g.addColorStop(1,"#0000");ctx.fillStyle=g;ctx.fillRect(0,0,W,H);
 };
 glow(W*.2,H*.12,W*.49,"#f7d66b38");glow(W*.78,0,W*.45,"#8ff0b11f");
 const panel=(x,yy,w,h,r,color,border)=>{
  ctx.beginPath();ctx.roundRect(x,yy,w,h,r);ctx.fillStyle=color;ctx.fill();
  if(border){ctx.strokeStyle=border;ctx.lineWidth=2;ctx.stroke();}
 };
 panel(50,44,W-100,H-88,32,"#ffffff14","#ffffff2e");
 for(const x of panels)panel(x,top,boxW,end-top,17,"#ffffff14");
 if(havePhoto){
  const emoji=getComputedStyle(document.querySelector(".photo") ?? document.documentElement)
    .getPropertyValue("--emoji").trim() || '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", system-ui, sans-serif';
  for(const [i,player] of data.players.entries()){
   const appearance=player.appearance;
   if(!appearance)continue;
   const mx=panels[i]+boxW/2, my=photoTop+photoHeight/2;
   glow(mx,my,110,"#f7d66b25");
   for(const [cell,part] of appearance.parts.entries()){
    if(!part?.glyph)continue;
    const foot=part.part==="leftFoot"||part.part==="rightFoot";
    const x=mx+(cell%3-1-(foot ? .5 : 0))*photoSize;
    const yy=my+(Math.floor(cell/3)-1)*photoSize;
    ctx.save();
    ctx.translate(x,yy);
    ctx.scale(part.guard?1.1:1,(appearance.posture==="crouch" ? .92 : 1)*(part.guard?1.1:1));
    ctx.font=`${photoSize*.87}px ${emoji}`;
    ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillStyle=ink;
    ctx.shadowColor=part.guard?gold:part.part==="heart"?"#ff646380":"#0009";
    ctx.shadowBlur=part.guard?8:part.part==="heart"?5:8;
    ctx.shadowOffsetY=part.guard||part.part==="heart"?0:6;
    ctx.fillText(part.glyph,0,0);
    ctx.restore();
   }
  }
 }
 ctx.strokeStyle="#ffffff2e";ctx.lineWidth=1.5;
 for(const sy of separators){ctx.beginPath();ctx.moveTo(left,sy);ctx.lineTo(right,sy);ctx.stroke();}
 ctx.textBaseline="top";
 for(const q of layers){ctx.font=font(q.size,q.weight);ctx.fillStyle=q.color;ctx.fillText(q.text,q.x,q.y);}
 return canvas;
}

let generation=0,current=null,status="idle",busy=false,lastKey="";
const ui=()=>Object.fromEntries(["panel","save","intent","hint"].map(k=>[k,document.querySelector("#score-image-"+k)]));
export function clearResultImage(){
 generation++;
 if(current)URL.revokeObjectURL(current.href);
 current=null;status="idle";busy=false;lastKey="";
 const {panel,save,intent}=ui();
 panel.hidden=true;panel.open=false;save.hidden=true;save.removeAttribute("href");intent.removeAttribute("href");
}
export function prepareResultImage(data){
 const key=JSON.stringify([language,data]);if(key===lastKey)return;
 clearResultImage();lastKey=key;const id=generation;
 const {panel,save,intent,hint}=ui(),label=words[language]??words.en;
 panel.hidden=false;panel.querySelector("summary").textContent=label[5];save.textContent=label[1];intent.textContent=label[2];
 intent.href=data.intent;hint.textContent="";status="loading";
 const fail=()=>{if(id===generation){status="failed";hint.textContent=label[4];}};
 const render=()=>{
  if(id!==generation)return;
  try{paintResultImage(data).toBlob(blob=>{
   if(id!==generation)return;if(!blob){fail();return;}
   try{
    const file=typeof File==="function"?new File([blob],"songen3-result.png",{type:"image/png"}):null;
    current={href:URL.createObjectURL(blob),file,text:data.text,url:data.url};save.href=current.href;save.hidden=false;
    hint.textContent=label[3];status="ready";
   }catch{fail();}
  },"image/png");}catch{fail();}
 };
 if(document.fonts?.status==="loading")document.fonts.ready.then(render,render);else render();
}
export function shareResultImage(){
 if(busy)return;
 const {panel,save,intent}=ui();const item=current;
 if(!item){panel.open=true;if(status==="failed")window.open(intent.href,"_blank","noopener,noreferrer");return;}
 const can=()=>{try{return item.file&&typeof navigator.share==="function"&&navigator.canShare?.({files:[item.file]})===true&&navigator.canShare({files:[item.file],text:item.text,url:item.url})===true;}catch{return false;}};
 if(!can()){panel.open=true;save.click();window.open(intent.href,"_blank","noopener,noreferrer");return;}
 busy=true;const id=generation;
 const done=error=>{if(id!==generation)return;busy=false;if(error&&error.name!=="AbortError")panel.open=true;};
 try{Promise.resolve(navigator.share({files:[item.file],text:item.text,url:item.url})).then(()=>done(),done);}catch(error){done(error);}
}

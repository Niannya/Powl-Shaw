export interface Item {href:string;mediaType:string}
export class EPUB{
 constructor(loader:{
 loadText:(path:string)=>Promise<string|null>
 getSize:(path:string)=>number
 loadItem:(item:Item)=>Promise<string>
 unloadItem:(item:Item)=>void
 createDocument:(item:Item)=>Promise<Document>
 destroy:()=>void
 })
 init():Promise<this>
 sections:Array<{id:string;size:number;load:()=>Promise<string>;unload:()=>void;createDocument:()=>Promise<Document>}>
 resources:{manifest:Item[]}
 rendition:{layout?:string}
 metadata:Record<string,unknown>
 destroy():void
}

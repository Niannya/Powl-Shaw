export class Overlayer {
 readonly element:SVGSVGElement
 static underline:(rects:DOMRectList,options:{color:string;width:number})=>SVGElement
 static highlight:typeof Overlayer.underline
 static squiggly:typeof Overlayer.underline
 add(key:string,range:Range,draw:typeof Overlayer.underline,options:{color:string;width:number}):void
 redraw():void
}

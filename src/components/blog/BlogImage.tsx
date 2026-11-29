import Image from 'next/image';

export function BlogImage({src,alt,width,height,className,priority=false,sizes='(max-width: 850px) 100vw, 850px'}:{
  src:string;alt:string;width:number;height:number;className?:string;priority?:boolean;sizes?:string;
}) {
  const widths = [480,960,1440].filter(size => size < width);
  const sources = [...widths.map(size => src + '?w=' + size + ' ' + size + 'w'), src + ' ' + width + 'w'].join(', ');
  return <picture>
    <source srcSet={sources} sizes={sizes}/>
    <Image className={className} src={src} alt={alt} width={width} height={height}
      loading={priority?'eager':'lazy'} fetchPriority={priority?'high':undefined} unoptimized/>
  </picture>;
}

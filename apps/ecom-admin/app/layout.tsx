import './portal.css';
export const metadata={title:'Walkify · Online store',manifest:'/manifest.webmanifest',
  icons:{apple:'/icon-192.png'},robots:{index:false,follow:false}};
export const viewport={themeColor:'#2e1d33'};
export default function Layout({children}:{children:React.ReactNode}){
  return <html lang="en"><body>{children}</body></html>;
}

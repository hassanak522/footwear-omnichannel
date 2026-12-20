import './style.css';
import './walkify-design.css';
import EnterprisePortalFrame from './EnterprisePortalFrame';

// R15D1_CROSS_WORKSPACE_DESIGN
export const metadata={title:'Walkify',description:'Walkify Retail and Operations Management'};
export default function Layout({children}:{children:React.ReactNode}){return <html lang="en"><body><EnterprisePortalFrame>{children}</EnterprisePortalFrame></body></html>}

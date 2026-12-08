import type {ReactNode} from 'react';

import CostingNavigation from './CostingNavigation';

export default function BusinessIntelligenceLayout({
 children
}:{
 children:ReactNode;
}){

 return (

  <>

   <CostingNavigation/>

   {children}

  </>

 );

}

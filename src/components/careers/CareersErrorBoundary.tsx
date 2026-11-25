'use client';

import {Component,type ErrorInfo,type ReactNode} from 'react';
import Link from 'next/link';
import {BriefcaseBusiness} from 'lucide-react';

type Props={children:ReactNode};
type State={failed:boolean;attempt:number};

export class CareersErrorBoundary extends Component<Props,State>{
 state:State={failed:false,attempt:0};

 static getDerivedStateFromError(){return {failed:true};}

 componentDidCatch(error:Error,_info:ErrorInfo){
  // Keep browser diagnostics useful without logging any profile or CV data.
  console.error('[careers-ui-render-error]',{name:error.name});
 }

 private retry=()=>this.setState(state=>({failed:false,attempt:state.attempt+1}));

 render(){
  if(this.state.failed)return <main className="careers-status-page" aria-labelledby="careers-render-error-heading">
   <section className="card careers-status-card">
    <BriefcaseBusiness className="careers-status-icon" size={38} aria-hidden="true"/>
    <p className="careers-status-label">AI EARN CAREERS</p>
    <h2 id="careers-render-error-heading">Careers could not display this page</h2>
    <p role="alert">The workspace encountered a display error. Your saved profile and CV data have not been changed.</p>
    <div className="careers-actions careers-status-actions">
     <button className="btn btn-primary" type="button" onClick={this.retry}>Retry</button>
     <Link href="/dashboard" className="btn">Return to dashboard</Link>
    </div>
   </section>
  </main>;
  return <CareersRenderAttempt key={this.state.attempt}>{this.props.children}</CareersRenderAttempt>;
 }
}

function CareersRenderAttempt({children}:{children:ReactNode}){return <>{children}</>;}

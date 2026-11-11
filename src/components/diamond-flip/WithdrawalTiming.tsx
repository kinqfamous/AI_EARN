'use client';
import { useEffect } from 'react';
import { safeCountdown, displayTimestamp } from '@/lib/diamond-flip/dates';
import { countdownText } from './client';

export function WithdrawalTiming({requestedAt,eligibleAt,completed,now}:{requestedAt:unknown;eligibleAt:unknown;completed:boolean;now:number}) {
  const seconds=safeCountdown(eligibleAt,now);
  const invalid=seconds===null;
  useEffect(()=>{if(invalid){const diagnosticId=crypto.randomUUID();console.warn('[diamond-flip-timestamp]',{diagnosticId,field:'withdrawalEligibility'});}},[invalid]);
  return <><p>Requested: {displayTimestamp(requestedAt)}</p><p>Eligible after: {displayTimestamp(eligibleAt)}</p><b>{completed?'Completed':seconds===null?'Countdown unavailable — refresh status. Your withdrawal remains recorded.':seconds>0?countdownText(seconds):'Eligible · awaiting safe processing'}</b></>;
}

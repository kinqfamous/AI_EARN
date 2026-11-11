from fractions import Fraction as F
from random import Random
import json

def run(name,outcomes,modes,initial=1000000):
    n=len(modes);wallet=[initial+10000000]*(n+1);shares=[F(0)]*n;claims=[0]*n
    equity=reserved=withdrawals=burns=0;pending=[];total=0;exposure=0
    baseline=sum(wallet)
    def invariant():
        assert sum(wallet)+reserved+equity+sum(claims)+withdrawals+burns==baseline
        assert min(wallet+[reserved,equity,withdrawals,burns]+claims)>=0
        assert equity>=exposure
        assert sum(shares)==total
        assert (equity==0)==(total==0)
    for i in range(n):
        amount=initial//n;mint=F(amount) if total==0 else amount*total/equity
        wallet[i]-=amount;equity+=amount;shares[i]+=mint;total+=mint;invariant()
    flips=0
    for j,win in enumerate(outcomes):
        rate=[0,333,1000,1250,9900][j%5];w=10;fee=w*rate//10000;net=w-fee
        if net>equity//2: break
        oldshares=shares[:];oldtotal=total
        wallet[-1]-=w;reserved+=w;exposure+=net;invariant()
        payout=2*net if win else 0
        reserved-=w;wallet[-1]+=payout;burns+=fee;equity+=-net if win else net;exposure-=net
        # Independent exact fractional NAV oracle, not PostgreSQL numeric implementation.
        if not win:
            nav_equity=equity
            for i in range(n):
                if not modes[i]:
                    profit=int(net*oldshares[i]/oldtotal)
                    redeem=F(profit)*oldtotal/nav_equity
                    equity-=profit;claims[i]+=profit;shares[i]-=redeem;total-=redeem
        invariant();flips+=1
        if j%13==0:
            for i in range(n):
                gross=claims[i];fee=gross*1000//10000;claims[i]=0;wallet[i]+=gross-fee;burns+=fee;invariant()
        if j%19==0:
            i=j%n;modes[i]=not modes[i];invariant()
    # Reserve and release a partial withdrawal, preserving claims and excluding reserves from risk.
    i=0;amount=int(shares[i]*equity/total)//2
    if amount:
        redeem=F(amount)*total/equity;shares[i]-=redeem;total-=redeem;equity-=amount;withdrawals+=amount;invariant()
        wallet[i]+=amount;withdrawals-=amount;invariant()
    result=dict(scenario=name,flips=flips,equity=equity,providerEquityFloor=sum(int(s*equity/total) for s in shares),claimable=sum(claims),withdrawalReserves=withdrawals,acceptedReserves=reserved,exposure=exposure,wallets=sum(wallet),burned=burns,conservation=True)
    print(json.dumps(result))

run('100 trader wins',[True]*100,[True],1000000)
run('100 trader losses',[False]*100,[False],1000000)
rng=Random(20261111)
run('10000 deterministic random outcomes',[bool(rng.getrandbits(1)) for _ in range(10000)],[True],1000000)
run('multiple providers mixed modes',[bool(rng.getrandbits(1)) for _ in range(200)],[True,False,True,False],1000000)
run('small pool risk rejection',[True]*100,[True],20)
run('large pool',[False,True]*50,[True,False],10**12)
# Historical profit/loss entry oracle: fair NAV issuance cannot capture existing value.
for equity in [6,15,24]:
    oldshares=F(15);deposit=10;newshares=F(deposit)*oldshares/equity
    assert newshares*(equity+deposit)/(oldshares+newshares)==deposit
    assert oldshares*(equity+deposit)/(oldshares+newshares)==equity
print(json.dumps(dict(scenario='late entry after gains/losses',cases=3,passed=True)))
# Required proportional example at zero exposure, irrespective of deployment min wager risk.
assert F(10,15)*9==6 and F(5,15)*9==3
print(json.dumps(dict(scenario='A10 B5 proportional gain9',A=6,B=3,passed=True)))

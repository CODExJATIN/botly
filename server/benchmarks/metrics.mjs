export function metrics(grades,ids){
 const relevant=Object.keys(grades).filter(id=>grades[id]>0)
 if(!relevant.length)return null
 const hits=k=>ids.slice(0,k).filter(id=>grades[id]>0).length
 const rank=ids.findIndex(id=>grades[id]>0)+1
 const dcg=list=>list.slice(0,5).reduce((sum,g,i)=>sum+(2**g-1)/Math.log2(i+2),0)
 return {recall3:hits(3)/relevant.length,recall5:hits(5)/relevant.length,precision3:hits(3)/3,mrr:rank?1/rank:0,ndcg5:dcg(ids.map(id=>grades[id]??0))/dcg(Object.values(grades).sort((a,b)=>b-a))}
}

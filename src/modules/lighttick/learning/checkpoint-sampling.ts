// Retain all source versions on the paper. Bound only the input to the item writer.
// Stratified positions cover early, intermediate and final objectives even at 364 lessons.
export function sampleCheckpoint<T>(rows: T[], count: number): T[] {
  if (rows.length <= count) return rows;
  return Array.from({length:count}, (_,i)=>rows[Math.round(i*(rows.length-1)/(count-1))]!);
}

export function compactDesign(row: {
  number:number; objective:string; kind:string; design:Record<string,unknown>;
}) {
  const rubric = row.design.exercise_rubric;
  return {
    number:row.number, kind:row.kind, objective:row.objective.slice(0,200),
    objective_id:(`L${row.number}:${row.objective}`).slice(0,200),
    design:{
      primary_concept:String(row.design.primary_concept ?? "").slice(0,80),
      exercise_rubric:Array.isArray(rubric) ? rubric.slice(0,2).map(r=>({
        title:String(r.title).slice(0,40),standard:String(r.standard).slice(0,100),
      })) : [],
    },
  };
}

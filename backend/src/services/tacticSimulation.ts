export interface SimulationRule {
    version: 1;
    minSpendVnd: number;
    roasOperator: 'gte' | 'lt';
    roasPercent: number;
    startHour: number;
    endHour: number;
    action: 'increase' | 'decrease' | 'pause';
    changePercent?: number;
}
const metrics = ['spendVnd','revenueVnd','budgetVnd','roasPercent','installs','cpiVnd'] as const;
const comparisons = {
    gt:(a:number,b:number)=>a>b, gte:(a:number,b:number)=>a>=b,
    lt:(a:number,b:number)=>a<b, lte:(a:number,b:number)=>a<=b, eq:(a:number,b:number)=>a===b
};
interface Condition {metric:typeof metrics[number]; operator:keyof typeof comparisons; value:number}
export interface ConditionalRule extends Omit<SimulationRule,'version'|'minSpendVnd'|'roasOperator'|'roasPercent'> {
    version:2; id:string; frequency:'hourly'|'daily'; conditions:Condition[];
}

export function isSimulationRule(value: unknown): value is SimulationRule|ConditionalRule {
    if (!value || typeof value !== 'object') return false;
    const r = value as Partial<SimulationRule> | Partial<ConditionalRule>;
    const nonnegative = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
    const hour = (n: unknown, max: number) => nonnegative(n) && Number.isInteger(n) && n <= max;
    const conditionsValid = r.version===1 ? nonnegative(r.minSpendVnd) && nonnegative(r.roasPercent)
        && (r.roasOperator==='gte' || r.roasOperator==='lt') :
        r.version===2 && typeof r.id==='string' && /^[\w-]{1,64}$/.test(r.id)
        && (r.frequency==='daily' || r.frequency==='hourly') && Array.isArray(r.conditions)
        && r.conditions.length>0 && r.conditions.length<=32
        && r.conditions.every(c=>c && metrics.includes(c.metric) && Object.hasOwn(comparisons,c.operator) && nonnegative(c.value));
    return conditionsValid && hour(r.startHour, 23) && hour(r.endHour, 24) && r.startHour !== r.endHour
        && (r.action === 'pause' || ((r.action === 'increase' || r.action === 'decrease')
            && nonnegative(r.changePercent) && r.changePercent > 0 && r.changePercent <= 100));
}

export function validTacticRules(rules: unknown): boolean {
    if(!Array.isArray(rules))return false;
    const ids=new Set<string>();
    return rules.every(r=>{
        if(!isSimulationRule(r))return r && r.version===undefined && typeof r.if==='string' && typeof r.then==='string';
        if(r.version===1)return true;
        if(ids.has(r.id))return false;
        ids.add(r.id);return true;
    });
}

interface SimulationInputs {
    hour: number;
    tacticStatus: string;
    campaignStatus: string;
    budgetVnd: number;
    spendVnd: number | null;
    revenueVnd: number | null;
    installs?: number | null;
}

export function simulateTactic(rules: unknown[], inputs: SimulationInputs, dailyUsed:string[] = [], legacySpendVnd = inputs.spendVnd) {
    const { hour, tacticStatus, campaignStatus, budgetVnd, spendVnd, revenueVnd } = inputs;
    const roasPercent = spendVnd !== null && spendVnd > 0 && revenueVnd !== null
        ? revenueVnd * 100 / spendVnd : null;
    let selectedRule: number | null = null;
    let projectedBudgetVnd = budgetVnd;
    let projectedStatus = campaignStatus;
    const decisions = rules.map((rule, index) => {
        const number = index + 1;
        const skip = (reason: string) => ({ number, rule, ruleKey: null, selected: false, reason });
        if (!isSimulationRule(rule)) return skip('Rule cũ hoặc chưa hợp lệ. Cần cấu hình lại.');
        if (tacticStatus !== 'Active') return skip('Tactic đang tạm dừng.');
        if (campaignStatus !== 'ON') return skip('Campaign chưa bật.');
        const inWindow = rule.startHour < rule.endHour
            ? hour >= rule.startHour && hour < rule.endHour
            : hour >= rule.startHour || hour < rule.endHour;
        if (!inWindow) return skip('Ngoài khung giờ.');
        if(rule.version===2){
            const values = {spendVnd,revenueVnd,budgetVnd,roasPercent,installs:inputs.installs??null,
                cpiVnd:inputs.installs && inputs.installs>0 && spendVnd!==null?spendVnd/inputs.installs:null};
            for(const c of rule.conditions){
                const actual=values[c.metric];
                if(actual===null)return skip('Thiếu dữ liệu: '+c.metric);
                if(!comparisons[c.operator](actual,c.value))return skip('Điều kiện chưa đạt: '+c.metric+' = '+actual);
            }
            if(rule.frequency==='daily' && dailyUsed.includes(rule.id))return skip('Rule Daily đã thực thi hoặc đang đối soát trong ngày.');
        } else {
            if (legacySpendVnd === null) return skip('Chưa có số liệu trong kỳ.');
            if (legacySpendVnd < rule.minSpendVnd) return skip('Spend dưới ngưỡng.');
            if (revenueVnd === null) return skip('Chưa đủ dữ liệu cohort revenue.');
            if (legacySpendVnd <= 0) return skip('Spend chưa dương để tính ROAS.');
            const legacyRoas = revenueVnd * 100 / legacySpendVnd;
            if (rule.roasOperator === 'gte' ? legacyRoas < rule.roasPercent : legacyRoas >= rule.roasPercent)
                return skip('ROAS ngoài ngưỡng.');
        }
        if (rule.action !== 'pause' && budgetVnd <= 0) return skip('Thiếu ngân sách dương.');
        if (selectedRule !== null) return skip('Cùng khớp, ưu tiên rule #' + selectedRule + '.');
        selectedRule = number;
        if (rule.action === 'pause') projectedStatus = 'OFF';
        else {
            const direction = rule.action === 'increase' ? 1 : -1;
            projectedBudgetVnd = Math.round(budgetVnd * (100 + direction * rule.changePercent!) / 100);
        }
        return { number, rule, ruleKey:rule.version===2?rule.id:null, selected: true, reason: 'Khớp điều kiện, được chọn.' };
    });
    return { inputs, roasPercent, decisions, selectedRule, projectedBudgetVnd, projectedStatus };
}

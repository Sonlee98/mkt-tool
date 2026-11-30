import assert from 'node:assert/strict';
import test from 'node:test';
import { simulateTactic, validTacticRules, type SimulationRule } from '../src/services/tacticSimulation.js';

const scale: SimulationRule = {
    version: 1, minSpendVnd: 100, roasOperator: 'gte', roasPercent: 120,
    startHour: 6, endHour: 9, action: 'increase', changePercent: 20
};
const inputs = {
    hour: 6, tacticStatus: 'Active', campaignStatus: 'ON',
    budgetVnd: 1000, spendVnd: 100, revenueVnd: 120
};

test('inclusive thresholds and ordered rules give the same projection on replay', () => {
    const rules = [{ if: 'text', then: 'text' }, scale, { ...scale, action: 'pause' }];
    const result = simulateTactic(rules, inputs);
    assert.equal(result.selectedRule, 2);
    assert.equal(result.projectedBudgetVnd, 1200);
    assert.equal(result.projectedStatus, 'ON');
    assert.match(result.decisions[2].reason, /#2/);
    assert.deepEqual(simulateTactic(rules, inputs), result);
});

test('zero reported revenue triggers a low ROAS rule, missing data does not', () => {
    const rules = [{ ...scale, roasOperator: 'lt', roasPercent: 50, action: 'pause' }];
    assert.equal(simulateTactic(rules, { ...inputs, revenueVnd: 0 }).projectedStatus, 'OFF');
    for (const partial of [{ revenueVnd: null }, { spendVnd: 0 }, { spendVnd: null }, { tacticStatus: 'Paused' }]) {
        assert.equal(simulateTactic(rules, { ...inputs, revenueVnd: 0, ...partial }).selectedRule, null);
    }
});

test('hour windows include the start, exclude the end and support midnight', () => {
    const rules = [{ ...scale, action: 'decrease', startHour: 22, endHour: 7 }];
    for (const hour of [22, 0, 6]) {
        assert.equal(simulateTactic(rules, { ...inputs, hour }).projectedBudgetVnd, 800);
    }
    for (const hour of [7, 21]) {
        assert.equal(simulateTactic(rules, { ...inputs, hour }).selectedRule, null);
    }
});

test('legacy rules round-trip while invalid structured rules are rejected', () => {
    assert.ok(validTacticRules([{ if: 'legacy', then: 'legacy' }, scale]));
    assert.ok(!validTacticRules([{ ...scale, endHour: 6 }]));
    assert.ok(!validTacticRules([{ ...scale, changePercent: 101 }]));
    assert.ok(!validTacticRules([{ ...scale, roasPercent: null }]));
});

test('AND requires all metrics and Daily follows the rule ID across reordering', () => {
    const rule = {version:2, id:'scale', frequency:'daily', startHour:0, endHour:24,
        conditions:[{metric:'installs',operator:'gte',value:5},{metric:'cpiVnd',operator:'lte',value:20}],
        action:'increase',changePercent:10};
    assert.ok(validTacticRules([rule]));
    assert.equal(validTacticRules([rule,rule]),false);
    assert.equal(simulateTactic([rule], inputs).selectedRule,null);
    assert.equal(simulateTactic([rule], {...inputs,installs:4}).selectedRule,null);
    assert.equal(simulateTactic([rule], {...inputs,installs:5,spendVnd:110}).selectedRule,null);
    assert.equal(simulateTactic([rule], {...inputs,installs:5}).projectedBudgetVnd,1100);
    assert.equal(simulateTactic([{},rule], {...inputs,installs:5},['scale']).selectedRule,null);
    assert.equal(simulateTactic([{...rule,frequency:'hourly'}], {...inputs,installs:5},['scale']).selectedRule,1);
});

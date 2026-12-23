const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../web_script.js'), 'utf8');

function extractDetailInfo(nodes, recruiterText = '赵倩', recruiterAttrText = '') {
  const recruiter = {
    innerText: recruiterText,
    textContent: recruiterText,
    querySelector: selector => selector === '.boss-info-attr' && recruiterAttrText
      ? {innerText: recruiterAttrText, textContent: recruiterAttrText}
      : null,
    querySelectorAll: selector => selector.includes('.boss-info-attr > *')
      ? [{innerText: recruiterText, textContent: recruiterText}]
      : [],
  };
  const document = {
    querySelector(selector) {
      if (selector === '.job-boss-info') return recruiter;
      if (selector === '.name h1') return {
        innerText: 'VLA 工程师', closest: () => ({querySelector: () => ({innerText: '10K'})}),
      };
      if (selector === '.job-sec-text') return {innerText: '机器人岗位描述'};
      if (selector === '.btn-startchat') return {
        innerText: '立即沟通', dataset: {url: '/add'}, getAttribute: () => '/chat',
      };
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script[type="application/ld+json"]') return [];
      const choices = selector.split(',').map(item => item.trim());
      return nodes.filter(node => choices.some(choice => node.selectors.includes(choice)));
    },
  };
  const context = {document, module: {exports: {}}, URL, location: new URL('https://www.zhipin.com/job_detail/test.html')};
  vm.runInNewContext(source, context);
  return context.module.exports.readBossDetail(Date.now() + 10000, true);
}

const extractDetailCompany = async (nodes, recruiterText) => (await extractDetailInfo(nodes, recruiterText)).company;

test('recruiter name is not accepted when no company source exists', async () => {
  const company = await extractDetailCompany([
    {selectors: ['.job-boss-info .boss-info-attr > :first-child'], innerText: '赵倩'},
  ]);
  assert.equal(company, '');
});

test('company-specific source wins even when recruiter appears earlier', async () => {
  const company = await extractDetailCompany([
    {selectors: ['.job-boss-info .boss-info-attr > :first-child'], innerText: '李云辉'},
    {selectors: ['.job-detail-company .company-name'], innerText: '阿童木机器人'},
  ], '李云辉');
  assert.equal(company, '阿童木机器人');
});

test('list card ignores recruiter name and accepts only company source', async () => {
  const {extractBossCardCompany} = require('../web_script.js');
  const card = {
    querySelectorAll(selector) {
      const choices = selector.split(',').map(item => item.trim());
      return [
        {selectors: ['.boss-name'], innerText: '赵倩'},
        {selectors: ['.company-name'], innerText: '成都长数机器人'},
      ].filter(node => choices.some(choice => node.selectors.includes(choice)));
    },
  };
  assert.equal(extractBossCardCompany(card), '成都长数机器人');
});

test('headhunter role keeps the recruiting organization and remains scoreable', async () => {
  const info = await extractDetailInfo([], '卢智泓\n聚猎 · 猎头顾问', '聚猎 · 猎头顾问');
  assert.equal(info.company, '聚猎');
  assert.equal(info.companyType, 'recruiter_agency');
  assert.equal(info.skip, false);
});

test('ordinary in-house HR card is not classified as a headhunter', async () => {
  const info = await extractDetailInfo([], '王女士\n阿童木机器人 · HR', '阿童木机器人 · HR');
  assert.equal(info.companyType, 'recruiter_company');
  assert.equal(info.skip, false);
});

test('company and role line identifies an in-house company without using the recruiter name', async () => {
  const info = await extractDetailInfo([], '王女士\n阿童木机器人 · HR', '阿童木机器人 · HR');
  assert.equal(info.company, '阿童木机器人');
  assert.equal(info.skip, false);
});

test('headhunter organization is kept separate from the hiring company', async () => {
  const info = await extractDetailInfo([], '卢智泓\n聚猎 · 猎头顾问', '聚猎 · 猎头顾问');
  const {withCardCompany} = require('../web_script.js');
  const resolved = withCardCompany(info, '用人单位');
  assert.equal(resolved.recruiterCompany, '聚猎');
  assert.equal(resolved.company, '用人单位');
  assert.equal(resolved.companyType, 'list_card_company');
  assert.equal(info.recruiterCompany, '聚猎');
  assert.equal(info.company, '聚猎');
  assert.equal(info.companyType, 'recruiter_agency');
  assert.equal(info.skip, false);
});

test('a recruiter name without a company and role line stays unknown', async () => {
  const info = await extractDetailInfo([], '赵倩', '赵倩');
  assert.equal(info.company, '');
});

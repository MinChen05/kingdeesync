module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // 关闭标题长度上限（原因：本仓库提交规范要求标题尾附「（原因：xxx）」动机说明，
    // 既有规范提交标题普遍超过 config-conventional 默认 100 字符上限，
    // 保留默认值会把所有符合规范的提交全部拒掉；type/scope 等其余规则不受影响）
    'header-max-length': [0, 'always', 500],
  },
};

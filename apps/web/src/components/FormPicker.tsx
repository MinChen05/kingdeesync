import { Checkbox, Spin, Tag } from 'antd';
import React, { useMemo } from 'react';
import { FORM_CATEGORIES } from '@/constants/formCategories';
import type { V1Form } from '@/services/v1';

const { Group: CheckboxGroup } = Checkbox;

export interface FormPickerProps {
  forms: V1Form[];
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  loading?: boolean;
}

/**
 * 表单范围选择器 — 按业务分类勾选同步表单。
 *
 * （原因：B7 统一——sync 启动面板与 schedule 任务编辑抽屉曾有两条
 * 近似实现：分类归组、全选/半选、禁用项标注、空选语义「同步全部已启用
 * 表单」逐段重复；两处口径漂移过一次「其他」分类行为，收敛为单组件）
 *
 * 空选语义：value 为空数组 = 不限制范围（同步全部已启用表单），调用方
 * 直接透传空数组即可。
 */
const FormPicker: React.FC<FormPickerProps> = ({
  forms,
  value,
  onChange,
  disabled,
  loading,
}) => {
  const categorizedForms = useMemo(() => {
    const result: {
      label: string;
      items: { name: string; enabled: boolean }[];
    }[] = [];
    const allKnownForms = new Set<string>();

    for (const cat of Object.values(FORM_CATEGORIES)) {
      const items = cat.forms.map((name) => {
        const form = forms.find((item) => item.form_name === name);
        if (form) allKnownForms.add(name);
        return { name, enabled: form?.enabled ?? true };
      });
      if (items.length > 0) {
        result.push({ label: cat.label, items });
      }
    }

    const others = forms
      .filter((form) => !allKnownForms.has(form.form_name))
      .map((form) => ({ name: form.form_name, enabled: form.enabled }));
    if (others.length > 0) {
      result.push({ label: '其他', items: others });
    }

    return result;
  }, [forms]);

  const allFormNames = useMemo(
    () =>
      forms
        .map((form) => form.form_name)
        .sort((a, b) => a.localeCompare(b, 'zh-Hans')),
    [forms],
  );
  const allSelected =
    allFormNames.length > 0 &&
    allFormNames.every((name) => value.includes(name));
  const partiallySelected = value.length > 0 && !allSelected;

  const toggleCategory = (categoryNames: string[], select: boolean) => {
    const kept = value.filter((name) => !categoryNames.includes(name));
    const enabledNames = categoryNames.filter(
      (name) =>
        categorizedForms
          .flatMap((cat) => cat.items)
          .find((item) => item.name === name)?.enabled ?? true,
    );
    onChange(select ? [...kept, ...enabledNames] : kept);
  };

  return (
    <div className="form-picker">
      <div className="form-picker-toolbar">
        <span className="form-picker-count">
          已选 <strong>{value.length}</strong> / {allFormNames.length}
        </span>
        <Checkbox
          checked={allSelected}
          indeterminate={partiallySelected}
          disabled={disabled || allFormNames.length === 0}
          onChange={(event) =>
            onChange(event.target.checked ? allFormNames : [])
          }
        >
          全选表单
        </Checkbox>
      </div>
      <Spin spinning={Boolean(loading)}>
        <div className="form-picker-categories">
          {categorizedForms.map((category) => {
            const categoryNames = category.items.map((item) => item.name);
            const enabledNames = category.items
              .filter((item) => item.enabled)
              .map((item) => item.name);
            const selectedCount = categoryNames.filter((name) =>
              value.includes(name),
            ).length;
            const categorySelected =
              enabledNames.length > 0 &&
              enabledNames.every((name) => value.includes(name));
            return (
              <div key={category.label} className="form-picker-category">
                <div className="form-picker-category-heading">
                  <Checkbox
                    checked={categorySelected}
                    indeterminate={selectedCount > 0 && !categorySelected}
                    disabled={disabled || enabledNames.length === 0}
                    onChange={(event) =>
                      toggleCategory(categoryNames, event.target.checked)
                    }
                  >
                    {category.label}
                  </Checkbox>
                  <Tag bordered={false}>
                    {selectedCount}/{category.items.length}
                  </Tag>
                </div>
                <CheckboxGroup
                  value={value.filter((name) => categoryNames.includes(name))}
                  onChange={(values) => {
                    const kept = value.filter(
                      (name) => !categoryNames.includes(name),
                    );
                    onChange([...kept, ...(values as string[])]);
                  }}
                  disabled={disabled}
                  className="form-picker-options"
                >
                  {category.items.map((item) => (
                    <Checkbox
                      key={item.name}
                      value={item.name}
                      disabled={disabled || !item.enabled}
                    >
                      <span>{item.name}</span>
                      {!item.enabled && <small>已停用</small>}
                    </Checkbox>
                  ))}
                </CheckboxGroup>
              </div>
            );
          })}
        </div>
      </Spin>
      {value.length === 0 && (
        <div className="form-picker-empty" aria-live="polite">
          未选择表单，将同步全部已启用表单
        </div>
      )}
    </div>
  );
};

export default FormPicker;

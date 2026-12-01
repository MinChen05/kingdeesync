import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { V1Form } from '@/services/v1';
import FormPicker from './FormPicker';

const makeForm = (name: string, enabled = true): V1Form =>
  ({
    form_name: name,
    enabled,
  }) as V1Form;

describe('FormPicker 表单范围选择器', () => {
  it('已知分类归组，未收录表单落入「其他」兜底', () => {
    render(
      <FormPicker
        forms={[makeForm('物料'), makeForm('自定义中间表')]}
        value={[]}
        onChange={() => {}}
      />,
    );
    // 「物料」属于基础资料分类；未收录的走「其他」
    expect(screen.getByText('基础资料')).toBeInTheDocument();
    expect(screen.getByText('其他')).toBeInTheDocument();
    expect(screen.getByText('自定义中间表')).toBeInTheDocument();
  });

  it('已停用表单禁用勾选并标注「已停用」', () => {
    render(
      <FormPicker
        forms={[makeForm('物料', false)]}
        value={[]}
        onChange={() => {}}
      />,
    );
    // 用「已停用」角标定位其所在 label 的 input（原因：FORM_CATEGORIES
    // 全集里「物料清单」等名称与 /物料/ 正则部分匹配，按文本查询会多命中）
    const label = screen.getByText('已停用').closest('label');
    const checkbox = label?.querySelector('input');
    expect(checkbox).not.toBeNull();
    expect(checkbox).toBeDisabled();
    expect(checkbox?.value).toBe('物料');
  });

  it('空选时展示「将同步全部已启用表单」语义提示', () => {
    render(
      <FormPicker forms={[makeForm('物料')]} value={[]} onChange={() => {}} />,
    );
    expect(
      screen.getByText('未选择表单，将同步全部已启用表单'),
    ).toBeInTheDocument();
  });

  it('空选点击「全选表单」回调完整清单（按拼音序）', () => {
    const onChange = vi.fn();
    render(
      <FormPicker
        forms={[makeForm('物料'), makeForm('仓库')]}
        value={[]}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByLabelText('全选表单'));
    expect(onChange).toHaveBeenLastCalledWith(['仓库', '物料']);
  });

  it('全选态下点击「全选表单」回调空数组（受控取消全选）', () => {
    const onChange = vi.fn();
    render(
      <FormPicker
        forms={[makeForm('物料'), makeForm('仓库')]}
        value={['仓库', '物料']}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByLabelText('全选表单'));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('分类全选只纳入启用表单，跳过已停用项', () => {
    const onChange = vi.fn();
    render(
      <FormPicker
        forms={[makeForm('物料'), makeForm('客户资料', false)]}
        value={[]}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByLabelText('基础资料'));
    expect(onChange).toHaveBeenLastCalledWith(['物料']);
  });

  it('部分选择时「全选表单」呈半选态', () => {
    render(
      <FormPicker
        forms={[makeForm('物料'), makeForm('仓库')]}
        value={['物料']}
        onChange={() => {}}
      />,
    );
    const selectAll = screen.getByLabelText('全选表单') as HTMLInputElement;
    expect(selectAll.indeterminate).toBe(true);
  });
});

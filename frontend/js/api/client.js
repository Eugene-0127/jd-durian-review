async function api(path, data = {}) {
  const response = await fetch('/api/' + path, {
    method: 'POST',
    headers: {'Content-Type':'application/json','X-Local-Token':token},
    body: JSON.stringify(data)
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || '操作失败');
  return result;
}

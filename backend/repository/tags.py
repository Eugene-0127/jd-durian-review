"""标签（评价分类）的计数 SQL，仪表盘、标签页和导出共用。"""


def review_tag_sql(column):
    # 页面点击的分类以"页面点击:"开头，统计时去掉前缀，与普通分类合并。
    return f"CASE WHEN substr({column},1,5)='页面点击:' THEN substr({column},6) ELSE {column} END"


# 先把所有有效评价的观察记录一次性归并到"分类名"，再按商品/分类/轮次计数。
# 原先每个标签行都要对观察表做两次相关子查询；现在只扫描一遍。
# "页面默认"只归入"全部"分类，与原规则一致。
TAG_COUNTS = """WITH seen AS MATERIALIZED (
    SELECT o.sku, CASE WHEN o.filter_name LIKE '页面点击:%' THEN substr(o.filter_name,6)
                       WHEN o.filter_name='页面默认' THEN '全部' ELSE o.filter_name END AS name,
           o.run_id, o.review_key
    FROM review_observations o JOIN active_reviews r ON r.sku=o.sku AND r.review_key=o.review_key),
  per_run AS MATERIALIZED (SELECT sku,name,run_id,count(DISTINCT review_key) AS n FROM seen GROUP BY sku,name,run_id),
  total AS MATERIALIZED (SELECT sku,name,count(DISTINCT review_key) AS n FROM seen GROUP BY sku,name)
SELECT t.*, coalesce(pr.n,0) AS collected, coalesce(tt.n,0) AS local_count
FROM tag_runs t JOIN active_products p ON p.sku=t.sku
LEFT JOIN per_run pr ON pr.sku=t.sku AND pr.name=t.name AND pr.run_id=t.run_id
LEFT JOIN total tt ON tt.sku=t.sku AND tt.name=t.name"""


def tag_counts_sql():
    """返回标签行，附带 collected（本轮样本数）与 local_count（本地全部样本数）。"""
    return TAG_COUNTS

# DBMS Shell Lab

A browser lab for the **112 DBMS placement questions** of the end-semester practice
set — five PostgreSQL and three MongoDB questions for each of the fourteen study days.

Every question is a hands-on task: the lab loads the question's sample data into a
real shell, you write the query or the aggregation pipeline, and the lab compares
what you printed with the expected answer.

**Live site:** <https://muditagrawal2007.github.io/dbms-shell-lab/>

## What is in the box

| File | What it is |
| --- | --- |
| `index.html` | The whole lab: one page, no build step, no dependencies |
| `lab.js` | The UI: outline, question card, shell, data panel, grading |
| `lab.css` | The styles |
| `sqlengine.js` | A small PostgreSQL-flavoured SQL engine (parser + executor) that runs in the browser |
| `engine.js` | A small mongosh emulator (find, aggregate, update, delete, projections, pipelines) |
| `bank.js` | The 112 questions with their sample data, tasks and step-by-step reasoning |
| `golden.js` | The expected answer for each question, used for grading |
| `test.html` | A self-test page that replays every reference answer through the grader |
| `tools/` | The build and verification scripts |

## The two shells

**SQL questions** run on `sqlengine.js`, which implements the slice of PostgreSQL
these questions need:

`SELECT` with `DISTINCT`, `FROM` (tables, subqueries, CTEs, views), `INNER`/`LEFT`/
`RIGHT`/`FULL`/`CROSS` joins, `WHERE`, `GROUP BY` (including `GROUP BY <ordinal>`
and `GROUP BY <output alias>`), `HAVING`, `ORDER BY` (expressions, aliases,
ordinals, `NULLS FIRST/LAST`), `LIMIT`/`OFFSET`, `UNION [ALL]`, `INTERSECT`,
`EXCEPT`, scalar and correlated subqueries, `EXISTS`, `IN (subquery)`, `CASE`,
`COALESCE`, `NULLIF`, window functions (`ROW_NUMBER`, `RANK`, `DENSE_RANK`, `LAG`,
`LEAD`, aggregates with `OVER` and `ROWS BETWEEN … PRECEDING`), `EXTRACT`,
`TO_CHAR`, `SUBSTRING … FROM … FOR …`, `TRIM`, `SPLIT_PART`, `INTERVAL` arithmetic,
`INSERT`, `UPDATE`, `DELETE`, `CREATE VIEW`, `ALTER TABLE … ADD COLUMN` and
`BEGIN`/`SAVEPOINT`/`ROLLBACK TO`/`COMMIT`.

It also keeps PostgreSQL's numeric behaviour: `int / int` truncates, `AVG` is
numeric, `ROUND(x, n)` keeps its scale, and `NULL` propagates through arithmetic.

**MongoDB questions** run on `engine.js`, a mongosh emulator that supports
`find` (with filters, projections, `sort`, `skip`, `limit`), `insertOne`/`insertMany`,
`updateOne`/`updateMany` (with `$set`, `$inc`, `$unset`, `$push`, `$addToSet`,
`$pull`, `$pop`, `$rename`, `$currentDate`), `deleteOne`/`deleteMany`,
`replaceOne`, and aggregation pipelines (`$match`, `$project`, `$group`, `$sort`,
`$limit`, `$skip`, `$unwind`, `$lookup`, `$addFields`, `$count`, `$set`,
`$addToSet`, `$first`, `$last`) with the usual query operators (`$eq`, `$ne`,
`$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$nin`, `$all`, `$size`, `$exists`, `$type`,
`$elemMatch`, `$not`, `$and`, `$or`, `$nor`, `$regex`).

## Grading

The answer for each question was produced by running the reference solution through
the engines, so grading is exact: the columns, the rows and their order are
compared, and for the questions that change data the resulting tables and
collections are compared as well.

## Building and verifying

```bash
node tools/build_bank.js        # question bank -> bank.js
node tools/build_golden.js      # reference answers -> golden.js
node tools/verify_sql.js        # all 70 SQL answers against the bank's expected output
node tools/verify_mongo.js      # all 42 MongoDB answers against the bank's expected output
node tools/crosscheck_ns.js     # all 112 answers against the platform's own expected outputs
```

`tools/platform-order.json` holds the order the questions appear in the practice
assignment (five SQL then three MongoDB per day) together with their topics and marks.

## Credits

Question set and study plan by **Satyaki Das** (Innovation in Education).

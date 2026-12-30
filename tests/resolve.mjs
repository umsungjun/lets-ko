// node 가 "@/..." 와 확장자 없는 경로를 읽게 한다. package.json 의 test 명령이 부른다
import { registerHooks } from "node:module";

const SRC = new URL("../src/", import.meta.url);

registerHooks({
  resolve: (name, context, next) => {
    const isOurs = !context.parentURL?.includes("/node_modules/");
    if (!isOurs || !/^(@|\.\.?)\//.test(name)) return next(name, context);
    const [path, base] = name.startsWith("@/")
      ? [name.slice(2), SRC]
      : [name, context.parentURL];
    if (path.endsWith(".json")) {
      const found = next(new URL(path, base).href, context);
      return { ...found, importAttributes: { type: "json" } };
    }
    const file = /\.[mc]?[jt]s$/.test(path) ? path : `${path}.ts`;
    return next(new URL(file, base).href, context);
  },
});

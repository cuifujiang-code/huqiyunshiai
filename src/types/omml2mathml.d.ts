declare module 'omml2mathml' {
  /**
   * 将 OMML (m:oMath) DOM 节点转换为 MathML 元素。
   * 该库无官方类型声明，此处按实际调用签名补充最小声明。
   */
  function omml2mathml(node: Element): Element
  export default omml2mathml
}

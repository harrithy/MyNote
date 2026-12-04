# 当我们拿到一个对象的引用时，如何知道这个对象是什么类型、有哪些方法呢？

#  type()

print(type(123))  # <class 'int'>
print(type('str'))  # <class 'str'>
# 如果一个变量指向函数或者类，也可以用type()判断：
print(type(abs))  # <class 'builtin_function_or_method'>
print(type(123) == type(456))  # True
print(type(123) == int)  # True
# 使用 type 判断一个对象是否是函数

import types

def fn():
    pass

print(type(fn) == types.FunctionType)  # True
print(type(abs) == types.BuiltinFunctionType)  # True
print(type(lambda x: x) == types.LambdaType)  # True
print(type((x for x in range(10))) == types.GeneratorType)  # True